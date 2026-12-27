// SPDX-License-Identifier: MIT
/** Project one plan reading and its code links into version progress and
 * paged status rows. planVersionStatus opens a snapshot for standalone reads. */
import { ticketsOf } from "../shared/ticket-names.js";
import { stateInVersion } from "./plan-shown-state.js";
import { createHash } from "node:crypto";
import { hash } from "../shared/identity.js";
import { proposeLink, type LinkProposal } from "./code-links-planned.js";
import { withPlan } from "./plan-snapshot.js";
import type { CodeLinkOptions, GraphSummary } from "./code-links-types.js";
import type { PlanCode } from "./plan-code.js";
import { progressContext } from "./plan-progress.js";
import type { PlanRecords } from "./plan-records-read.js";
import { versionShape, type PlanReading } from "./plan-version-shape.js";
import {
  entriesDigester,
  entryDigest,
  planVersionsSchema,
  PlanVersionError,
  type EntryProgressState,
  type ItemLink,
  type PlanVersionEntry,
} from "./plan-versions.js";
import * as table from "./plan-versions-table.js";
import type { ArchitectureStore } from "./store.js";

export interface ProgressCounts {
  total: number;
  planned: number;
  built: number;
  /** Settled by the design alone, with no code (an accepted decision). */
  accepted: number;
  unverified: number;
  dropped: number;
  carried: number;
  /** Optional entries switched off: shown, never in `total`. */
  disabled: number;
}
/** What a version counts a record as: done is built, or settled with no code;
 * gone is what is in it no longer, or was left out of it. */
export const countedAs: Record<EntryProgressState, "done" | "to-do" | "gone"> =
  {
    built: "done",
    accepted: "done",
    planned: "to-do",
    unverified: "to-do",
    dropped: "gone",
    carried: "gone",
    disabled: "gone",
  };
/** How many are in it still, and how many of them are done. */
export function howFar(progress: ProgressCounts) {
  const states = Object.entries(countedAs) as [
    EntryProgressState,
    (typeof countedAs)[EntryProgressState],
  ][];
  const count = (...as: string[]) =>
    states.reduce(
      (n, [state, one]) => n + (as.includes(one) ? progress[state] : 0),
      0,
    );
  return { total: count("done", "to-do"), done: count("done") };
}
export interface PlanVersionItem {
  /** Record ID as stored in the plan, e.g. `R1`. */
  item: string;
  /** Record ID as code links and the architecture index name it, e.g. `plan:R1`. */
  record: string;
  title: string;
  kind: string;
  /** The imported plan document the record is defined in, when it is not
   * the native plan. */
  document?: string;
  group: string;
  /** What the version counts it as. */
  state: EntryProgressState;
  /** In the open version, how the record is shown everywhere, where that is
   * another word: a question is open, a decision proposed, work in progress. */
  status?: string;
  reason?: string;
  /** Only all its live parts build it, not its own code links. */
  requires?: "parts";
  /** The tickets it names; absent without any. */
  tickets?: string[];
  /** The stored entry as shown (`entryDigest`); absent when the record is
   * not in the version. A drop, carry or replan sends it as expectedEntry. */
  entry?: string;
  /** Active code links now (state from the code-link resolver). */
  links: { id: string; state: string; identity: string; path: string }[];
  /** Built with no code link of its own: the built records that satisfy it
   * or are its parts (at most five), each with some of its linked code. */
  builtThrough?: {
    item: string;
    title: string;
    links: { identity: string; path: string }[];
  }[];
  /** Not built yet, and made of parts (its clauses: each its own record
   * with its own links): the parts it still waits on, neither built,
   * accepted, dropped nor disabled (at most five), and how many there are. */
  missingParts?: { item: string; title: string; state: EntryProgressState }[];
  missingPartsTotal?: number;
  /** No code link yet and a planned location: the link it proposes (only
   * when exactly one symbol is there), or why none is. Never applied. */
  proposal?: LinkProposal;
  /** Still to build although code is linked: it was linked when the item
   * entered the version, and that code has not changed since. Built is new
   * work, so it counts once the code changes (or a new link is added). */
  unchangedSincePlanned?: true;
}
export interface PlanVersionStatus {
  schema: typeof planVersionsSchema;
  /** Identifies the ordered item list, independent of offset and page size. */
  snapshot?: string;
  /** Compact outcomes for all requested IDs, even outside the detail page. */
  selected?: {
    item: string;
    state: EntryProgressState;
    group: string;
    entry: string;
    code: Partial<Record<ItemLink["state"], number>>;
  }[];
  /** Plan revision (planning records) the answer was read with. */
  revision: string;
  /** A page of versions, newest first, with their item counts. */
  versions: { id: string; title: string; status: string; items: number }[];
  versionsTotal: number;
  /** The requested version, or the open one, or the latest; null when none exists. */
  version: {
    id: string;
    title: string;
    note: string;
    status: "open" | "finished";
    startedFrom: string;
    /** Every entry as read (`entriesDigest`); a finish sends it back. */
    entriesDigest: string;
    /** Membership in the filtered list, in the same order as entriesDigest. */
    filterDigest?: string;
    progress: ProgressCounts;
    /** Progress per group, in first-planned order (up to 100 groups). */
    groups: { group: string; progress: ProgressCounts }[];
    groupsTotal: number;
    /** Items still to build (planned or unverified): the first 100, and how many. */
    toBuild: string[];
    toBuildTotal: number;
    /** The open version only: records planned in the current plan whose
     * linked code is gone (a link resolved `missing`), whether or not they
     * are in this version: the first 100, and how many. */
    missingCode: MissingCode[];
    missingCodeTotal: number;
    /** One page of the version's items (or of those to build, with `toBuildOnly`). */
    items: PlanVersionItem[];
    itemsTotal: number;
    offset: number;
    nextOffset: number | null;
  } | null;
  graph: GraphSummary | null;
}

export interface MissingCode {
  item: string;
  record: string;
  title: string;
  kind: string;
  /** The links whose code is gone. */
  links: { id: string; state: string; identity: string; path: string }[];
}

export interface StatusPage {
  /** A version ID; default the open version, else the latest. */
  version?: string;
  /** Item page (default 0 and 100). */
  offset?: number;
  limit?: number;
  /** Restrict rows to these IDs while still counting the whole version. */
  itemIds?: ReadonlySet<string>;
  /** Page only the items still to build. */
  toBuildOnly?: boolean;
  /** Identify the filtered set for readers that append later pages. */
  includeFilterDigest?: boolean;
  /** Guard a status continuation with the version, records and progress. */
  includeSnapshot?: boolean;
  /** Versions page, newest first (default 0 and 20). */
  versionsOffset?: number;
  versionsLimit?: number;
}

export const emptyCounts = (): ProgressCounts => ({
  total: 0,
  planned: 0,
  built: 0,
  accepted: 0,
  unverified: 0,
  dropped: 0,
  carried: 0,
  disabled: 0,
});
const listedGroups = 100;
const listedToBuild = 100;
const listedMissing = 100;
export function pageArgument(
  value: number | undefined,
  fallback: number,
  max: number,
) {
  const n = value ?? fallback;
  if (!Number.isSafeInteger(n) || n < 0 || n > max)
    throw new PlanVersionError(
      "invalid-input",
      `Paging values must be whole numbers from 0 to ${max}.`,
    );
  return n;
}

/** One item as status shows it (its record looked up by itself). A
 * finished version keeps the links that built it; those are shown. */
export function itemRow(
  records: PlanRecords,
  entry: {
    item: string;
    group: string;
    reason?: string;
    links?: string[];
    state?: PlanVersionEntry["state"];
    baseline?: Record<string, string>;
  },
  state: EntryProgressState,
  current: readonly ItemLink[],
  /** The version is open. A finished one is history: it says how it ended,
   * whatever its records have become. */
  open: boolean,
): PlanVersionItem {
  const baseline = entry.baseline;
  const shown = entry.links
    ? current.filter((l) => entry.links!.includes(l.id))
    : current;
  const record = records.record(entry.item);
  const tickets = record ? ticketsOf(record) : [];
  const document = record && records.documentOf(entry.item);
  const status = open && record ? stateInVersion(record, state) : state;
  return {
    item: entry.item,
    record: "plan:" + entry.item,
    title: record?.title ?? "",
    kind: record?.kind ?? "",
    // Provenance: an imported plan document's record names that document.
    ...(document && !records.nativeDocuments.has(document) ? { document } : {}),
    group: entry.group,
    state,
    ...(status !== state ? { status } : {}),
    ...(entry.reason ? { reason: entry.reason } : {}),
    ...(record?.requires ? { requires: record.requires } : {}),
    ...(tickets.length ? { tickets } : {}),
    ...(entry.state
      ? { entry: entryDigest({ ...entry, state: entry.state }) }
      : {}),
    // A record that requires its parts is not built by its own code: its
    // row names the parts it waits on instead.
    ...(state === "planned" &&
    !record?.requires &&
    baseline &&
    current.length &&
    current.every((l) => baseline[l.id] === l.fingerprint)
      ? { unchangedSincePlanned: true as const }
      : {}),
    links: shown.map(({ id, state, identity, path }) => ({
      id,
      state,
      identity,
      path,
    })),
  };
}

/** Code planned in the current plan but no longer there: each record with
 * a link resolved `missing`, in record order. A version is a shape of the
 * design, so records built in an earlier version count as well; superseded
 * records and those dropped from the version do not. Without a code graph
 * nothing can be confirmed gone. */
function missingCode(
  records: PlanRecords,
  code: PlanCode,
  entryOf: (item: string) => PlanVersionEntry | undefined,
): { items: MissingCode[]; total: number } {
  const items: MissingCode[] = [];
  let total = 0;
  if (!code.view) return { items, total };
  for (const { record, links } of code.records()) {
    if (!record.startsWith("plan:")) continue;
    const gone = links.filter((l) => l.state === "missing");
    if (!gone.length) continue;
    const item = record.slice(5);
    const found = records.record(item);
    if (
      !found ||
      found.status === "superseded" ||
      entryOf(item)?.state === "dropped"
    )
      continue;
    total++;
    if (items.length < listedMissing)
      items.push({
        item,
        record,
        title: found.title,
        kind: found.kind,
        links: gone.map(({ id, state, identity, path }) => ({
          id,
          state,
          identity,
          path,
        })),
      });
  }
  return { items, total };
}

/** `entries` in runs of `size`, one run at a time. */
export function* chunks<T>(entries: Iterable<T>, size: number): Generator<T[]> {
  let run: T[] = [];
  for (const entry of entries) {
    run.push(entry);
    if (run.length === size) {
      yield run;
      run = [];
    }
  }
  if (run.length) yield run;
}

/** One entry of `state` counted in `counts`. */
export function countProgress(
  counts: ProgressCounts,
  state: EntryProgressState,
) {
  if (state !== "disabled") counts.total++;
  counts[state]++;
}

/** One pass over the chosen version's entries: progress, groups, the items
 * still to build and one page of rows. Memory is one page plus the groups.
 * `onProgress` receives each entry and its state, in version order, as this
 * pass judged it (the build order of the same read). */
export function statusFrom(
  store: ArchitectureStore,
  snapshot: PlanReading,
  code: PlanCode,
  page: StatusPage,
  onProgress?: (entry: PlanVersionEntry, state: EntryProgressState) => void,
  visitItem?: (item: PlanVersionItem) => void,
): PlanVersionStatus {
  const db = store.db;
  const offset = pageArgument(page.offset, 0, Number.MAX_SAFE_INTEGER);
  const limit = Math.max(1, pageArgument(page.limit, 100, 1000));
  // A finished version is shown in its own shape (`plan-version-shape.ts`).
  const { version: chosen, plan: shape } = versionShape(
    store,
    snapshot,
    page.version,
  );
  if (page.version && !chosen)
    throw new PlanVersionError(
      "invalid-input",
      `No plan version ${page.version}.`,
    );
  const selected: PlanVersionStatus["selected"] = [];
  let snapshotKey: string | undefined;
  let version: PlanVersionStatus["version"] = null;
  if (chosen) {
    // Entries are read a chunk at a time, with their records, satisfiers,
    // parts and code links read together; the judge (one for the whole
    // version, so its memo and order are as before) asks the chunk first.
    let near = {
      records: shape.records,
      links: new Map<string, ItemLink[]>(),
      entries: new Map<string, PlanVersionEntry>(),
    };
    const linksOf = (id: string) => near.links.get(id) ?? code.linksOf(id);
    const judge = progressContext(
      {
        record: (id) => near.records.progressFacts(id),
        satisfiersOf: (id) => near.records.satisfiersOf(id),
        partsOf: (id) => near.records.partsOf(id),
        firstPartOf: (id) => near.records.firstPartOf(id),
      },
      linksOf,
      (id) => near.entries.get(id) ?? table.versionEntry(db, chosen.id, id),
    );
    const progress = emptyCounts();
    const groups = new Map<string, ProgressCounts>();
    const listedItems: string[] = [];
    const items: PlanVersionItem[] = [];
    let matching = 0;
    // The entries' digest made in the same pass.
    const digest = entriesDigester();
    // Code changes can swap two records across the filter without changing
    // the entries or the total. Hash progress in the same order as entries.
    const states =
      page.includeSnapshot || (page.toBuildOnly && page.includeFilterDigest)
        ? createHash("sha256")
        : null;
    for (const chunk of chunks(table.versionEntries(db, chosen.id), 256)) {
      const ids = chunk.map((entry) => entry.item);
      near = {
        records: shape.records.near(ids),
        links: code.linksNear(ids),
        entries: new Map(chunk.map((entry) => [entry.item, entry])),
      };
      for (const entry of chunk) {
        digest.add(entry);
        const links = near.links.get(entry.item)!;
        const state = judge.state(entry.item);
        let counts = groups.get(entry.group);
        if (!counts) groups.set(entry.group, (counts = emptyCounts()));
        countProgress(progress, state);
        countProgress(counts, state);
        const left = state === "planned" || state === "unverified";
        if (left && listedItems.length < listedToBuild)
          listedItems.push(entry.item);
        onProgress?.(entry, state);
        states?.update(state + "\n");
        if (page.itemIds) {
          if (!page.itemIds.has(entry.item)) continue;
          const code: Partial<Record<ItemLink["state"], number>> = {};
          for (const link of links) {
            if (entry.links && !entry.links.includes(link.id)) continue;
            code[link.state] = (code[link.state] ?? 0) + 1;
          }
          selected.push({
            item: entry.item,
            state,
            group: entry.group,
            entry: entryDigest(entry),
            code,
          });
        }
        if (page.toBuildOnly && !left) continue;
        const index = matching++;
        if (!visitItem && (index < offset || index >= offset + limit)) continue;
        const row = itemRow(
          near.records,
          entry,
          state,
          links,
          chosen.status === "open",
        );
        // Built through other records: name them and their code.
        if (state === "built" && !links.length) {
          const through = [
            ...near.records.satisfiersOf(entry.item),
            ...near.records.partsOf(entry.item),
          ]
            .filter((id) => judge.state(id) === "built")
            .slice(0, 5);
          if (through.length)
            row.builtThrough = through.map((id) => ({
              item: id,
              title: near.records.record(id)?.title ?? "",
              links: linksOf(id)
                .slice(0, 3)
                .map(({ identity, path }) => ({ identity, path })),
            }));
        }
        // Made of parts and not built yet: name the parts it waits on.
        if (state === "planned" || state === "unverified") {
          const waiting = judge
            .countedParts(entry.item)
            .map((id) => ({ id, part: judge.state(id) }))
            .filter(
              ({ part }) =>
                part !== "built" &&
                part !== "accepted" &&
                part !== "dropped" &&
                part !== "disabled",
            );
          if (waiting.length) {
            row.missingParts = waiting.slice(0, 5).map(({ id, part }) => ({
              item: id,
              title: near.records.record(id)?.title ?? "",
              state: part,
            }));
            row.missingPartsTotal = waiting.length;
          }
        }
        const record = links.length
          ? undefined
          : near.records.record(entry.item);
        const proposal =
          record && code.graph && code.view
            ? proposeLink(code.graph, code.view, record)
            : null;
        if (proposal) row.proposal = proposal;
        if (visitItem) visitItem(row);
        else items.push(row);
      }
    }
    const missing =
      chosen.status === "open"
        ? missingCode(snapshot.records, code, (id) =>
            table.versionEntry(db, chosen.id, id),
          )
        : { items: [], total: 0 };
    const entriesDigest = digest.value();
    const progressDigest = states?.digest("hex");
    // A finished version uses the records it closed with. Work on a later
    // version must not invalidate an unchanged historical list.
    if (page.includeSnapshot)
      snapshotKey = hash(
        JSON.stringify([
          "status",
          chosen.id,
          chosen.status,
          shape.revision,
          !!page.toBuildOnly,
          entriesDigest,
          progressDigest,
        ]),
      );
    version = {
      ...chosen,
      entriesDigest,
      ...(page.toBuildOnly && page.includeFilterDigest && progressDigest
        ? { filterDigest: progressDigest.slice(0, 16) }
        : {}),
      progress,
      groups: [...groups]
        .slice(0, listedGroups)
        .map(([group, progress]) => ({ group, progress })),
      groupsTotal: groups.size,
      toBuild: listedItems,
      toBuildTotal: progress.planned + progress.unverified,
      missingCode: missing.items,
      missingCodeTotal: missing.total,
      items,
      itemsTotal: matching,
      offset,
      nextOffset:
        !visitItem && offset + items.length < matching
          ? offset + items.length
          : null,
    };
  }
  return {
    schema: planVersionsSchema,
    ...(snapshotKey ? { snapshot: snapshotKey } : {}),
    ...(page.itemIds ? { selected } : {}),
    revision: snapshot.revision,
    versions: table.versionsPage(
      db,
      pageArgument(page.versionsOffset, 0, Number.MAX_SAFE_INTEGER),
      Math.max(1, pageArgument(page.versionsLimit, 20, 1000)),
    ),
    versionsTotal: table.versionCount(db),
    version,
    graph: code.summary,
  };
}

export type PlanVersionStatusInput = CodeLinkOptions & StatusPage;
/** A version's items with their state now, and progress per version and group. */
export async function planVersionStatus(
  input: PlanVersionStatusInput = {},
  /** Visit all matching rows inside the same read instead of keeping a page.
   * The returned summary has no items and no continuation. */
  visitItem?: (item: PlanVersionItem) => void,
): Promise<PlanVersionStatus> {
  return withPlan({ ...input, orEmpty: true }, false, (store, snapshot, code) =>
    statusFrom(store, snapshot, code, input, undefined, visitItem),
  );
}
