// SPDX-License-Identifier: MIT
/** A page of the plan's list (plan-list.ts): all records and the built ones
 * from the record browser's own page, what comes next from the build order,
 * and what needs attention from the open-work checks, one row for a record
 * however much is wrong with it. How each record stands is read from what was
 * judged of all of them once (plan-standing.ts). */
import type { DatabaseSync as Database } from "node:sqlite";
import {
  nextSections,
  type PlanList,
  type PlanListRow,
  type PlanListView,
  type PlanSection,
  type RowTrouble,
  type RecordInVersion,
} from "../shared/plan-list.js";
import { statusSettled } from "../architecture/plan-progress.js";
import { hash } from "../shared/identity.js";
import { designIssues } from "./design-issues.js";
import { designsMark, type DesignsRead } from "./service-source-attention.js";
import { ticketPatterns } from "../project/ticket-addresses.js";
import {
  hasPlanVersionTables,
  openVersion,
  versionEntry,
} from "../architecture/plan-versions-table.js";
import { entryDigest } from "../architecture/plan-versions.js";
import { capital, many } from "../shared/project-sentence.js";
import { answeredAbout } from "./answered-about.js";
import { answeredWords } from "../shared/answered-line.js";
import { studioState } from "../shared/stands.js";
import { howFar } from "../shared/version-progress.js";
import { planningRecordsFor } from "../architecture/plan-entities.js";
import { inGroup } from "../architecture/plan-search-rows.js";
import { planRowsFresh } from "../architecture/plan-rows.js";
import {
  storeActiveRevisionId,
  type ArchitectureStore,
} from "../architecture/store.js";
import { chunks, type ArchitectureView } from "../architecture/view.js";
import {
  everyIssue,
  type WorkIssue,
  type WorkItem,
} from "../architecture/work.js";
import { listCodeLinks } from "../architecture/code-links-list.js";
import { planItemDetail } from "../architecture/plan-item-reads.js";
import { withPlan } from "../architecture/plan-snapshot.js";
import { questionFrom, readingOf } from "../architecture/questions-read.js";
import { planShownStates } from "../architecture/plan-shown-state.js";
import { StudioError } from "./errors.js";
import { driftAmong } from "./plan-drifted.js";
import { doneStates, recordNext } from "./record-next.js";
import {
  checkStanding,
  codeIssuesOf,
  orderStanding,
  pagedWrites,
  read,
  standingOf,
  type PlanStanding,
} from "./plan-standing.js";
import { isBuiltKnown } from "../architecture/plan-code.js";
import { groupStanding } from "./plan-list-groups.js";
import { attentionCauses, causesKeeper } from "./plan-causes.js";
import { counting, planRoof } from "./plan-roof.js";
import { architectureWorkIssues } from "./service-architecture-queries.js";
import { architectureRecordsPage } from "./service-architecture-records.js";
import type { ArchitectureAccess } from "../architecture/access.js";
import type { SourceCatalogues } from "./service-source-catalogue.js";
import { revisionView } from "./service-revision-index.js";

export interface PlanListAsk {
  view: PlanListView;
  revision?: string | undefined;
  query?: string | undefined;
  kind?: string | undefined;
  owner?: string | undefined;
  /** Those that stand in any of these. */
  states?: readonly string[] | undefined;
  group?: string | undefined;
  conflicts?: boolean;
  /** Attention: the records that do not say when they are done instead. */
  withoutCheck?: boolean;
  /** Next and Attention: they have a place of their own. */
  withoutQuestions?: boolean;
  /** Next: the questions that whoever looks is to answer. They come first, in
   * the version or not, and those of others are left out. */
  yours?: readonly string[] | undefined;
  /** Next: with the whole version by its groups. */
  withRoof?: boolean;
  /** Attention: with what it comes from, one line for each. */
  withCauses?: boolean;
  /** Attention: how the designs are by now (`designsMark`). */
  designs?: string | undefined;
  offset: number;
  limit: number;
}
/** What the list is read with. */
export interface PlanListSource {
  architecture: ArchitectureAccess;
  sources: SourceCatalogues;
  standing: PlanStanding;
}

/** The statuses that say a record is done, as it is shown. */
export const doneStatuses = [
  "built",
  "decided",
  "implemented",
  "accepted",
  "reviewed",
  "answered",
];

export const toBeDecided = "to be decided";
/** What is wrong in a few words, the worst first. */
const briefs: [kind: WorkIssue["kind"], brief: string][] = [
  ["linked-code", "its code changed"],
  ["plan-drift", "code and plan differ"],
  ["broken-link", "something it is linked to was not found"],
  ["stale-evidence", "evidence is out of date"],
  ["changed-target", "a linked record changed"],
  ["moved-target", "a linked record moved"],
  ["retitled-target", "a linked record was renamed"],
  ["dropped-target", "a linked record was dropped"],
  ["diverged-target", "two copies differ"],
  ["missing-evidence", "nobody says how it was tried"],
  ["unknown-evidence", "evidence names no version that is kept"],
  ["unscoped-evidence", "evidence of what is not said"],
  ["unknown-link-review", "a link was never reviewed"],
  ["unresolved-type", "a type is not known"],
  ["open-decision", toBeDecided],
  ["open-question", "nobody has answered yet"],
  ["missing-criteria", "does not say when it is done"],
];
// What the code says comes worst first by itself (`codeChecks`).
const rankOf = new Map(
  briefs.map(([kind], i) => [kind, kind === "plan-drift" ? 0 : i]),
);
/** Above the rows whose worst is of this rank. */
const reasonAt = (rank: number) =>
  capital(
    briefs.findLast(([kind]) => rankOf.get(kind) === rank % briefs.length)![1],
  ) + (rank < briefs.length ? "" : ", in imported plans");
const briefOf = (issue: WorkIssue) =>
  issue.brief ?? briefs[rankOf.get(issue.kind)!]![1];

interface Reading {
  ask: PlanListAsk;
  view: ArchitectureView;
  store: ArchitectureStore;
  /** The plan as it is now, not an earlier version of it. */
  current: boolean;
  /** A record's state, by its ID in the plan. */
  stateOf: (id: string) => string | undefined;
  group:
    | { version: string; name: string; has: (id: string) => boolean }
    | undefined;
}
type Listed = Omit<PlanList, "revision" | "view" | "groups" | "mark">;
/** With the designs the list of now was made by, for who watches them. */
export type ReadPlanList = PlanList & { designs?: DesignsRead | undefined };

/** One page, read in the transaction that brought `standing` up to date. */
export async function planList(
  source: PlanListSource,
  ask: PlanListAsk,
  signal: AbortSignal,
): Promise<ReadPlanList | null> {
  const { standing } = source;
  const read = await revisionView(source.architecture, ask.revision);
  if (!read) return null;
  const { view, store } = read,
    { db } = store;
  const current = storeActiveRevisionId(store) === view.id;
  if (current) await checkStanding(standing, ask.offset === 0);
  const reading: Reading = {
    ask,
    view,
    store,
    current,
    stateOf: current ? standingOf(standing) : () => undefined,
    group: groupAsked(db, ask.group),
  };
  let listed: Listed & Pick<ReadPlanList, "designs">,
    attention: string | undefined;
  if (ask.view === "next") {
    await orderStanding(standing, signal);
    const roof = ask.withRoof ? planRoof(standing) : undefined,
      found = nextList(standing, reading);
    listed = {
      ...found,
      ...(ask.yours
        ? {
            othersQuestions: await questionsOfOthers(
              standing,
              ask.yours,
              found.total === 0,
              signal,
            ),
          }
        : {}),
      ...versionOf(standing),
      ...(roof ? { roof } : {}),
    };
  } else if (ask.view === "attention") {
    attention = await findWrong(source, reading, signal);
    const found = attentionList(reading),
      causes =
        current && ask.withCauses
          ? causesOf(standing.wrong!, db, ask.limit)
          : undefined;
    // What is to be decided, and somebody has answered: that stands with it.
    const open = (kind: string, status: string) =>
        statusSettled.has(kind) && status === "undecided",
      answered = current
        ? await answeredAbout(
            standing,
            [
              ...found.items.flatMap(({ id, kind, status }) =>
                open(kind, status) ? id.slice(5) : [],
              ),
              ...(causes?.lines ?? []).flatMap(({ id, brief }) =>
                brief === toBeDecided ? id.slice(5) : [],
              ),
            ],
            signal,
          )
        : new Map<string, never>();
    listed = {
      ...found,
      items: found.items.map((row) => {
        const found = answered.get(row.id.slice(5));
        return found && row.trouble && !row.trouble.brief
          ? { ...row, trouble: { ...row.trouble, brief: answeredWords(found) } }
          : row;
      }),
      withoutCheck: standing.wrong!.withoutCheck,
      ...(current ? { compared: standing.checked?.compared ?? 0 } : {}),
      ...(current ? { designs: standing.wrong!.designs } : {}),
      ...(causes
        ? {
            causes: {
              ...causes,
              lines: causes.lines.map((line) => {
                const found =
                  line.brief === toBeDecided
                    ? answered.get(line.id.slice(5))
                    : undefined;
                return found ? { ...line, brief: answeredWords(found) } : line;
              }),
            },
          }
        : {}),
    };
  } else listed = await recordList(source, reading, signal);
  const { failed, found } = standing.checked ?? {};
  // Which questions come before each of them is read from the build order.
  // Who asks for the causes shows those, and not the rows.
  const withQuestions = current && !ask.withCauses;
  if (withQuestions) await orderStanding(standing, signal);
  const before = withQuestions
    ? questionsBefore(store, view, listed.items)
    : new Map<string, string[]>();
  const parents = current
    ? parentsOf(db, listed.items)
    : new Map<string, never>();
  return {
    ...listed,
    revision: view.id,
    mark: hash(
      JSON.stringify([view.id, current && standing.mark, found, attention]),
    ),
    view: ask.view,
    groups: groupsOf(db),
    items: withGroups(db, listed.items).map((row) => {
      const waitsForAnswers = before.get(row.id),
        parent = parents.get(row.id);
      return {
        ...row,
        ...(waitsForAnswers?.length ? { waitsForAnswers } : {}),
        ...(parent ? { parent } : {}),
      };
    }),
    ...(current && failed ? { unread: failed } : {}),
    ...(current && !standing.codeRead ? { noCode: true } : {}),
    ...(current && !isBuiltKnown(db, standing.codeRead)
      ? { builtUnknown: true }
      : {}),
  };
}

async function recordList(
  { architecture, standing }: PlanListSource,
  reading: Reading,
  signal: AbortSignal,
): Promise<Listed> {
  const { ask, store, current, stateOf, group } = reading;
  // Who waits for whom, and what the version counts.
  if (current) await orderStanding(standing, signal);
  const states =
    ask.view === "built"
      ? doneStatuses.filter((one) => ask.states?.includes(one) ?? true)
      : ask.states;
  const page = (await architectureRecordsPage(
    architecture,
    ask.revision,
    {},
    {
      ...ask,
      group,
      sections: false,
      // Built is what the plan has done. That a design calls itself so is not.
      ofPlan: ask.view === "built",
      ...(current
        ? { kept: { table: "temp.standing", of: stateOf } }
        : { told: studioState }),
      ...(states ? { states } : {}),
    },
  ))!;
  const listed: Listed = grouped(standing, reading, page.total, states) ?? {
    total: page.total,
    offset: page.offset,
    nextOffset: page.nextOffset,
    owners: [],
    statuses: [],
    items: page.items.map(({ exact, ...record }) => ({
      ...rowOf(record, record.status),
      ...(exact ? { exact } : {}),
    })),
  };
  const wrong = current
    ? troublesOf(store.db, listed.items)
    : new Map<string, RowTrouble>();
  const places = current
    ? await codePlaces(standing, listed.items, signal)
    : undefined;
  return {
    ...listed,
    owners: page.owners.toSorted(([a], [b]) => a.localeCompare(b)),
    statuses: page.statuses,
    items: listed.items.map((row) => {
      const trouble = wrong.get(row.id),
        code = places?.get(row.id.slice(5))?.[0]?.path;
      return {
        ...row,
        ...(trouble ? { trouble } : {}),
        ...(code ? { code } : {}),
      };
    }),
  };
}

/** The same records by the groups of the open version. None where some are of
 * another catalogue, which no version has, nor where words were asked for:
 * then what fits best comes first. */
function grouped(
  standing: PlanStanding,
  reading: Reading,
  total: number,
  states: readonly string[] | undefined,
): Listed | undefined {
  const { ask, current, store } = reading;
  if (!current || ask.query || ask.conflicts || !planRowsFresh(store.db))
    return undefined;
  const version = groupStanding(standing);
  if (!version) return undefined;
  const found = kept(reading, "temp.grouped", "w.place", "0", {
    states,
    bySection: "grp",
  });
  return found.total === total
    ? {
        ...rowsOf(reading, found),
        sections: found.sections!,
        sectionsOf: { id: version.id, title: version.title },
      }
    : undefined;
}

/** Where the code of these records is now, as their links were found: one
 * can have moved since it was linked. */
const codePlaces = (
  { root }: PlanStanding,
  rows: readonly PlanListRow[],
  signal: AbortSignal,
) =>
  withPlan(
    { root, storedGraph: true, designLoaded: true, signal, orEmpty: true },
    false,
    (_store, _plan, code) =>
      code.linksNear(rows.map(({ id }) => id.replace(/^plan:/, ""))),
  );

export function questionsBefore(
  { db }: ArchitectureStore,
  view: ArchitectureView,
  rows: readonly { id: string; kind: string; status: string }[],
): Map<string, string[]> {
  const edges = view.edgesFromMany(rows.map(({ id }) => id));
  const isQuestion = (id: string) => view.entity(id)?.kind === "question";
  return questionsAskedBefore(db, rows, (id) =>
    (edges.get(id) ?? [])
      .filter((edge) => edge.kind === "depends-on" && isQuestion(edge.to))
      .map((edge) => edge.to.slice(5)),
  );
}
/** The questions that keep each of these from being built, whoever is to
 * answer them: of the open version's work as its order has it, through others
 * too; else those it depends on itself. A question is its own, in a version or
 * in none. */
export function questionsAskedBefore(
  db: Database,
  rows: readonly { id: string; kind: string; status: string }[],
  /** The questions a record depends on itself. */
  itsOwn: (id: string) => string[],
): Map<string, string[]> {
  const ordered = db.prepare("SELECT asks FROM temp.ordered WHERE id = ?"),
    counted = db.prepare("SELECT 1 FROM temp.progressed WHERE item = ?");
  return new Map(
    rows.map(({ id, kind, status }) => {
      const own = id.slice(5);
      if (kind === "question") return [id, [own]];
      const work = ordered.get(id);
      if (work) return [id, JSON.parse(String(work.asks)) as string[]];
      if (counted.get(own) || doneStates.has(status)) return [id, []];
      return [id, itsOwn(id)];
    }),
  );
}

function rowOf(
  {
    id,
    name,
    key,
    kind,
    owner,
    document,
    summary,
    conflictOf,
  }: {
    id: string;
    name?: string;
    key?: string;
    kind: string;
    owner: string;
    document: string;
    summary?: string | undefined;
    conflictOf?: string | undefined;
  },
  status: string,
): PlanListRow {
  const planned = id.startsWith("plan:");
  return {
    id,
    name: name || key || id.replace(/^plan:/, ""),
    kind,
    status,
    owner,
    group: "",
    document,
    ...(conflictOf ? { conflictOf } : {}),
    ...(!planned && kind !== "heading" && key && key !== name ? { key } : {}),
    // The beginning of what it says.
    ...(summary ? { gist: summary.slice(0, 300) } : {}),
  };
}

const troubleOf = (row: Record<string, unknown>): RowTrouble => ({
  brief: String(row.brief),
  more: Number(row.more),
  ...(row.drift ? { drift: true } : {}),
});
/** The code and the plan have come apart. */
const drifts = new Set<WorkIssue["kind"]>(["linked-code", "plan-drift"]);

/** What today's code says is wrong with these records. */
function troublesOf(db: Database, rows: readonly { id: string }[]) {
  return new Map(
    db
      .prepare(
        "SELECT id, brief, more, drift FROM temp.trouble WHERE id IN (SELECT value FROM json_each(?))",
      )
      .all(JSON.stringify(rows.map(({ id }) => id)))
      .map((row): [string, RowTrouble] => [String(row.id), troubleOf(row)]),
  );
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
function groupAsked(db: Database, name: string | undefined): Reading["group"] {
  if (!name) return undefined;
  // Without an open version no record is in a group.
  const version = openVersion(db)?.id;
  const one =
    version === undefined
      ? undefined
      : db.prepare(
          "SELECT 1 FROM plan_version_entries WHERE version = ? AND item = ? AND grp = ?",
        );
  return {
    version: version ?? "",
    name,
    has: (id) => !!one?.get(version!, id.replace(/^plan:/, ""), name),
  };
}
/** What these records are part of, where that is a record of the plan. */
function parentsOf(
  db: Database,
  rows: readonly PlanListRow[],
): Map<string, NonNullable<PlanListRow["parent"]>> {
  const read = db.prepare(
    `SELECT part.id AS part, whole.id, whole.title, whole.kind
     FROM json_each(?) AS asked
     CROSS JOIN plan_records AS part ON part.id = asked.value
     CROSS JOIN plan_records AS whole ON whole.id = substr(part.parent, 6)
     WHERE part.parent LIKE 'plan:%'`,
  );
  return new Map(
    read
      .all(JSON.stringify(rows.map(({ id }) => id.replace(/^plan:/, ""))))
      .map(({ part, id, title, kind }) => [
        `plan:${String(part)}`,
        { id: `plan:${String(id)}`, name: String(title), kind: String(kind) },
      ]),
  );
}

function withGroups(db: Database, rows: PlanListRow[]): PlanListRow[] {
  const version = openVersion(db);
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

/** The rows of `from` (a table of records by `plan:` ID, as `w`) that the
 * filters keep, in `order`: the IDs of one page and how many there are,
 * with the sum of `ready` over them, and the questions left out of them. */
function kept(
  { ask, view, store, current, stateOf, group }: Reading,
  from: string,
  order: string,
  ready: string,
  {
    states,
    bySection,
    nameOf = reasonAt,
  }: {
    /** Only those that stand so. */
    states?: readonly string[] | undefined;
    /** How many there are in each `grp` of the table, in its order, or of each
     * `rank`. */
    bySection?: "grp" | "rank";
    nameOf?: (rank: number) => string;
  } = {},
): {
  total: number;
  ready: number;
  ids: string[];
  questions?: number;
  sections?: PlanSection[];
} {
  const { db } = store;
  const words = (ask.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  // The plan's own rows, where they are those of what is shown.
  if (current && planRowsFresh(db)) {
    const conditions: [sql: string, ...string[]][] = [];
    if (ask.kind) conditions.push(["r.kind = ?", ask.kind]);
    if (ask.owner)
      conditions.push(["IFNULL(CAST(r.owner AS TEXT), 'null') = ?", ask.owner]);
    for (const some of [ask.states, states])
      if (some)
        conditions.push([
          "s.state IN (SELECT value FROM json_each(?))",
          JSON.stringify(some),
        ]);
    if (group) conditions.push(inGroup(group));
    for (const word of words)
      conditions.push([
        "(instr(lower(w.id), ?) > 0 OR instr(IFNULL(r.search_pre, lower(r.title)), ?) > 0 OR instr(r.search_post, ?) > 0)",
        word,
        word,
        word,
      ]);
    const args = conditions.flatMap(([, ...bound]) => bound);
    const isQuestion = "IFNULL(r.kind, '') = 'question'";
    if (ask.withoutQuestions) conditions.push([`NOT ${isQuestion}`]);
    const rows =
      `FROM ${from} AS w` +
      (conditions.length || ready.includes("s.") || order.includes("s.")
        ? " LEFT JOIN temp.standing AS s ON s.id = substr(w.id, 6)"
        : "") +
      (conditions.length
        ? " LEFT JOIN plan_records AS r ON r.rowid = (SELECT o.rowid FROM plan_records AS o WHERE o.id = substr(w.id, 6) LIMIT 1) WHERE " +
          conditions.map(([sql]) => sql).join(" AND ")
        : "");
    const sections =
      bySection === "grp" &&
      db
        .prepare(
          // Of the version as it counts them (plan-roof.ts), what was dropped
          // from a group is still a row of it.
          `SELECT w.grp AS name, COUNT(*) AS n, SUM(p.state NOT IN (${counting("gone")})) AS counted, SUM(p.state IN (${counting("done")})) AS done ${rows.replace(" AS w", " AS w LEFT JOIN temp.progressed AS p ON p.item = substr(w.id, 6)")} GROUP BY w.grp ORDER BY MIN(w.place)`,
        )
        .all(...args)
        .map((row) => ({
          name: row.name === null ? null : String(row.name),
          rows: Number(row.n),
          total: Number(row.counted ?? row.n),
          done: Number(row.done ?? 0),
        }));
    const reasons =
      bySection === "rank" &&
      db
        .prepare(
          `SELECT w.rank, COUNT(*) AS n, SUM(${ready}) AS ready ${rows} GROUP BY w.rank ORDER BY w.rank`,
        )
        .all(...args)
        .map((row) => ({
          name: nameOf(Number(row.rank)),
          rows: Number(row.n),
          ready: Number(row.ready),
        }));
    // The parts have all that is counted: it is not gone through again.
    const count = (of: "rows" | "ready") =>
      reasons ? reasons.reduce((n, one) => n + one[of], 0) : undefined;
    const counted =
      !reasons &&
      db
        .prepare(`SELECT COUNT(*) AS rows, SUM(${ready}) AS ready ${rows}`)
        .get(...args)!;
    const parts =
      sections ||
      (reasons &&
        reasons.map(({ name, rows: n }) => ({ name, rows: n, total: n })));
    return {
      total: count("rows") ?? Number((counted || {}).rows),
      ready: count("ready") ?? Number((counted || {}).ready ?? 0),
      ...(parts ? { sections: parts } : {}),
      ...(ask.withoutQuestions
        ? {
            questions: Number(
              db
                .prepare(
                  `SELECT COUNT(*) AS n ${rows.replace(`NOT ${isQuestion}`, isQuestion)}`,
                )
                .get(...args)!.n,
            ),
          }
        : {}),
      ids: db
        .prepare(`SELECT w.id ${rows} ORDER BY ${order} LIMIT ? OFFSET ?`)
        .all(...args, ask.limit, ask.offset)
        .map((row) => String(row.id)),
    };
  }
  // Else each record is read.
  const records = planningRecordsFor(store, view);
  const ids: string[] = [];
  let total = 0,
    free = 0,
    questions = 0;
  const all = db
    .prepare(
      `SELECT w.id, ${ready} AS ready FROM ${from} AS w LEFT JOIN temp.standing AS s ON s.id = substr(w.id, 6) ORDER BY ${order}`,
    )
    .all();
  for (const chunk of chunks(all)) {
    const found = records.getMany(chunk.map((row) => String(row.id)));
    for (const row of chunk) {
      const id = String(row.id);
      const record = found.get(id) ?? view.entity(id);
      if (!record) continue;
      const text = `${id} ${record.name} ${record.summary}`.toLowerCase();
      const state = stateOf(id.slice(5)) ?? record.status;
      if (
        (ask.kind && record.kind !== ask.kind) ||
        (ask.owner && record.owner !== ask.owner) ||
        (ask.states && !ask.states.includes(state)) ||
        (group && !group.has(id)) ||
        !words.every((word) => text.includes(word))
      )
        continue;
      if (ask.withoutQuestions && record.kind === "question") {
        questions++;
        continue;
      }
      free += Number(row.ready);
      if (total++ >= ask.offset && ids.length < ask.limit) ids.push(id);
    }
  }
  return {
    total,
    ready: free,
    ids,
    ...(ask.withoutQuestions ? { questions } : {}),
  };
}

/** The rows of `ids`, in their order. */
function rowsOf(
  { ask, view, store, stateOf }: Reading,
  {
    total,
    ids,
    questions,
  }: { total: number; ids: readonly string[]; questions?: number },
): Listed {
  const records = planningRecordsFor(store, view).getMany(ids);
  const end = ask.offset + ask.limit;
  return {
    total,
    ...(questions === undefined ? {} : { questions }),
    offset: ask.offset,
    nextOffset: end < total ? end : null,
    owners: [],
    statuses: [],
    items: ids.map((id) => {
      const record = records.get(id) ?? view.entity(id);
      return rowOf(
        record ?? { id, kind: "", owner: "", document: "" },
        stateOf(id.slice(5)) ?? record?.status ?? "",
      );
    }),
  };
}

/** These records of the plan, by their IDs in it. */
function planningOf({ store, view }: Reading, ids: readonly string[]) {
  const records = planningRecordsFor(store, view).getMany(
    ids.map((id) => "plan:" + id),
  );
  return new Map(ids.map((id) => [id, records.get("plan:" + id)]));
}

/** The version's open questions that are not for whoever looks, and whom the one
 * that is all there is left waits for: both of the same questions. */
async function questionsOfOthers(
  standing: PlanStanding,
  yours: readonly string[],
  isLeft: boolean,
  signal: AbortSignal,
): Promise<NonNullable<PlanList["othersQuestions"]>> {
  const others = standing.store.db
    .prepare(
      "SELECT s.id FROM temp.ordered AS o JOIN temp.standing AS s ON s.id = substr(o.id, 6) WHERE o.work = 'answer' AND s.state = 'open' AND s.id NOT IN (SELECT value FROM json_each(?))",
    )
    .all(JSON.stringify(yours))
    .map(({ id }) => String(id));
  const [one] = others;
  const waitsFor =
    isLeft && others.length === 1
      ? await read(standing, signal, (plan, code) => {
          const record = plan.records.record(one!),
            now = readingOf(standing.root, plan, {
              store: standing.store,
              code,
            });
          return record && questionFrom(now, record).waitsFor;
        })
      : undefined;
  return { count: others.length, ...(waitsFor ? { waitsFor } : {}) };
}
const sectionOf = (name: (typeof nextSections)[number]) =>
  nextSections.indexOf(name);
/** The open version's work by what it asks of whoever looks (`nextSections`),
 * in each part in the order it can be built: nobody begins with a choice, nor
 * with what waits or cannot be checked. Of the questions for whoever looks
 * those that hold up most come first. It is laid once, for as long as the order
 * and those questions are the same. */
function layNext(standing: PlanStanding, yours: readonly string[] | undefined) {
  const { db } = standing.store,
    from = JSON.stringify([standing.ordered, yours]);
  if (standing.next === from) return;
  // Whatever ends this before its end leaves nothing to go on from.
  standing.next = undefined;
  const choices = [...statusSettled, "question"]
    .map((kind) => `'${kind}'`)
    .join(", ");
  db.exec("DELETE FROM temp.next");
  if (yours?.length)
    db.prepare(
      `INSERT INTO temp.next (id, rank, holds)
       SELECT 'plan:' || s.id, ${sectionOf("Waits for you")}, IFNULL(h.records, 0) AS holds
       FROM temp.standing AS s LEFT JOIN (
         SELECT a.value AS question, COUNT(*) AS records
         FROM temp.ordered AS o, json_each(o.asks) AS a
         WHERE o.asks <> '[]' AND o.id <> 'plan:' || a.value GROUP BY a.value
       ) AS h ON h.question = s.id
       WHERE s.id IN (SELECT value FROM json_each(?)) AND s.kind = 'question' AND s.state = 'open'
       ORDER BY holds DESC, s.id`,
    ).run(JSON.stringify(yours));
  db.exec(
    `INSERT INTO temp.next (id, rank, holds)
     SELECT o.id,
       CASE WHEN o.waits > 0 THEN ${sectionOf("After others")}
         WHEN s.state = 'unverified' THEN ${sectionOf("Not checked")}
         WHEN s.kind IN (${choices}) THEN ${sectionOf("To decide")}
         ELSE ${sectionOf("You can begin")} END AS rank, 0
     FROM temp.ordered AS o LEFT JOIN temp.standing AS s ON s.id = substr(o.id, 6)
     ${yours ? "WHERE s.kind IS NOT 'question'" : ""}
     ORDER BY rank, o.place`,
  );
  standing.next = from;
}
function nextList(standing: PlanStanding, reading: Reading): Listed {
  const { db } = reading.store;
  layNext(standing, reading.ask.yours);
  const found = kept(
    reading,
    "temp.next",
    "w.place",
    `w.rank = ${sectionOf("You can begin")}`,
    { bySection: "rank", nameOf: (rank) => nextSections[rank]! },
  );
  const listed = rowsOf(reading, found);
  const wrong = troublesOf(db, listed.items);
  const waits = db.prepare(
    "SELECT o.waits_for ->> 0 AS waits_for, IFNULL(o.waits, 0) AS waits, n.holds FROM temp.next AS n LEFT JOIN temp.ordered AS o ON o.id = n.id WHERE n.id = ?",
  );
  const first = new Map(
    listed.items.map(({ id }) => [id, waits.get(id)!] as const),
  );
  const waitedFor = planningOf(
    reading,
    [...first.values()].flatMap(({ waits: n, waits_for }) =>
      n ? [String(waits_for)] : [],
    ),
  );
  return {
    ...listed,
    ...(found.sections ? { sections: found.sections } : {}),
    ready: found.ready,
    items: listed.items.map((row) => {
      const { waits_for, waits: n, holds } = first.get(row.id)!;
      const trouble: RowTrouble | undefined =
        wrong.get(row.id) ??
        (n
          ? {
              brief: `waits for ${waitedFor.get(String(waits_for))?.name || String(waits_for)}`,
              more: Number(n) - 1,
              waits: true,
              ...(waitedFor.get(String(waits_for))?.kind === "question"
                ? { waitsForAnswer: String(waits_for) }
                : {}),
            }
          : holds
            ? {
                brief: `holds up ${many(Number(holds), "record", "records")}`,
                more: 0,
                waits: true,
              }
            : undefined);
      return { ...row, ...(trouble ? { trouble } : {}) };
    }),
  };
}

/** The version whose work is listed, with its progress as it was judged for
 * the order; the last one, when none is open. */
function versionOf({
  store: { db },
  progress,
}: PlanStanding): Pick<PlanList, "version"> {
  if (!hasPlanVersionTables(db)) return {};
  const open = openVersion(db);
  if (open) {
    const { dropped, carried, disabled, unverified } = progress;
    return {
      version: {
        id: open.id,
        title: open.title,
        open: true,
        ...howFar(progress),
        unchecked: unverified,
        dropped,
        carried,
        leftOut: disabled,
      },
    };
  }
  const last = db
    .prepare(
      "SELECT id, title FROM plan_versions ORDER BY ordinal DESC LIMIT 1",
    )
    .get();
  return last
    ? {
        version: {
          id: String(last.id),
          title: String(last.title),
          open: false,
          total: 0,
          done: 0,
          unchecked: 0,
          dropped: 0,
          carried: 0,
          leftOut: 0,
        },
      }
    : {};
}

const check = "missing-criteria";
/** Brings `temp.wrong` up to date: the records something is wrong with, the
 * worst first, or those that do not say when they are done; kept while what
 * they are made from is the same. Returns a key of what is in it. */
async function findWrong(
  { architecture, sources, standing }: PlanListSource,
  { ask, view, store, current }: Reading,
  signal: AbortSignal,
): Promise<string> {
  const { db } = store;
  const from = JSON.stringify([
    view.id,
    !!ask.withoutCheck,
    current && [standing.mark, standing.checked],
  ]);
  const { wrong } = standing;
  if (
    wrong?.from === from &&
    // How the designs are is said of those that the plan of now rests on: for
    // an earlier version nothing is kept.
    current &&
    wrong.designs &&
    designsMark(wrong.designs) === ask.designs
  )
    return wrong.key;
  const { key, issues, designs } = await architectureWorkIssues(
    architecture,
    sources,
    view.id,
    signal,
    true,
    undefined,
    undefined,
    undefined,
    current
      ? (of, plans, stop) =>
          designIssues(standing.designs, of, plans, ask.designs, stop)
      : undefined,
  );
  const found = key + String(!!ask.withoutCheck);
  if (standing.wrong?.key !== found) {
    // Whatever ends this before its end leaves nothing to answer from.
    standing.wrong = undefined;
    db.exec(
      "CREATE TEMP TABLE IF NOT EXISTS wrong (place INTEGER PRIMARY KEY, id TEXT NOT NULL, brief TEXT NOT NULL, more INTEGER NOT NULL, drift INTEGER NOT NULL, rank INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS temp.wrong_id ON wrong (id); DELETE FROM temp.wrong;",
    );
    const keep = db.prepare(
      "INSERT INTO temp.wrong VALUES (NULL, ?, ?, ?, ?, ?)",
    );
    const keepCause = causesKeeper(db);
    const { add, end } = pagedWrites(db);
    const withoutCheck = ask.withoutCheck
      ? keepUnsaid(issues, (id) =>
          add(() => keep.run(id, briefs.at(-1)![1], 0, 0, briefs.length - 1)),
        )
      : keepWrong(
          issues,
          (...cause) => add(() => keepCause(...cause)),
          ({ id, brief }, more, drift, rank) =>
            add(() => keep.run(id, brief, more, Number(drift), rank)),
        );
    end();
    standing.wrong = { from, key: found, withoutCheck, designs };
  } else
    standing.wrong = { ...standing.wrong, from, designs, causes: undefined };
  return found;
}

/** What is wrong in the plan as it is now, found as for its list and kept in
 * `temp.causes`; none without a plan. */
export async function wrongNow(
  source: PlanListSource,
  designs: PlanListAsk["designs"],
  signal: AbortSignal,
) {
  const { standing } = source,
    read = await revisionView(source.architecture, undefined);
  if (!read) return null;
  await checkStanding(standing, true);
  const key = await findWrong(
    source,
    {
      ...read,
      ask: { view: "attention", designs, offset: 0, limit: 1 },
      current: true,
      stateOf: standingOf(standing),
      group: undefined,
    },
    signal,
  );
  const { withoutCheck, designs: found } = standing.wrong!;
  return {
    ...read,
    withoutCheck,
    designs: found,
    mark: hash(JSON.stringify([read.view.id, standing.mark, key])),
    unread: standing.checked?.failed,
  };
}

/** What needs attention by its causes: asked of the database once, for as long
 * as what was found stands. */
function causesOf(
  wrong: NonNullable<PlanListSource["standing"]["wrong"]>,
  db: Database,
  most: number,
) {
  if (wrong.causes?.most !== most)
    wrong.causes = { most, found: attentionCauses(db, most) };
  return wrong.causes.found;
}

/** The worst of a record, without the long words that agents read. */
interface Worst {
  id: string;
  brief: string;
}

/** The issues of `items`, without walking a document that has only records
 * without a check: those are counted. Every other is given to `each`, the
 * worst of each record to `keep`. */
function keepWrong(
  items: Iterable<WorkItem>,
  each: (issue: WorkIssue, rank: number, brief: string) => void,
  keep: (worst: Worst, more: number, drift: boolean, rank: number) => void,
): number {
  const rows = new Map<
    string,
    { rank: number; worst: Worst; briefs: Set<string>; drift: boolean }
  >();
  let withoutCheck = 0;
  const take = (issue: WorkIssue) => {
    if (issue.kind === check) return;
    const rank =
      rankOf.get(issue.kind)! +
      (issue.origin === "imported" ? briefs.length : 0);
    const { id } = issue,
      brief = briefOf(issue),
      worst: Worst = { id, brief };
    each(issue, rank, brief);
    const row = rows.get(id);
    const drift = drifts.has(issue.kind);
    if (!row)
      rows.set(id, {
        rank,
        worst,
        briefs: new Set([brief]),
        drift,
      });
    else {
      row.briefs.add(brief);
      row.drift ||= drift;
      if (rank < row.rank) Object.assign(row, { rank, worst });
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
  // Among equals as the plan has them.
  for (const { worst, briefs, drift, rank } of [...rows.values()].sort(
    (a, b) => a.rank - b.rank,
  ))
    keep(worst, briefs.size - 1, drift, rank);
  return withoutCheck;
}
function keepUnsaid(items: Iterable<WorkItem>, keep: (id: string) => void) {
  let count = 0;
  for (const item of items)
    for (const issue of "block" in item ? item.issues() : [item])
      if (issue.kind === check) {
        keep(issue.id);
        count++;
      }
  return count;
}

function attentionList(reading: Reading): Listed {
  const found = kept(reading, "temp.wrong", "w.place", "0", {
      bySection: "rank",
    }),
    listed = rowsOf(reading, found);
  const wrong = reading.store.db.prepare(
    "SELECT brief, more, drift, rank FROM temp.wrong WHERE id = ?",
  );
  return {
    ...listed,
    ...(found.sections ? { sections: found.sections } : {}),
    items: listed.items.map((row) => {
      const why = wrong.get(row.id)!,
        trouble = troubleOf(why);
      const isSaid =
        found.sections &&
        reasonAt(Number(why.rank)).startsWith(capital(trouble.brief));
      return { ...row, trouble: isSaid ? { ...trouble, brief: "" } : trouble };
    }),
  };
}

/** Everything the checks say about one record, in full: what the code says of
 * it from what was found for the list, its own gaps from it alone. */
export async function recordIssues(
  { architecture, sources, standing }: PlanListSource,
  { id, revision }: { id: string; revision?: string | undefined },
  signal: AbortSignal,
): Promise<WorkIssue[]> {
  const read = await revisionView(architecture, revision);
  if (!read?.view.entity(id)) throw new StudioError(404, "Record not found");
  const { view, store } = read;
  const current = storeActiveRevisionId(store) === view.id;
  if (current) await checkStanding(standing, false);
  const { issues } = await architectureWorkIssues(
    architecture,
    sources,
    view.id,
    signal,
    true,
    undefined,
    undefined,
    { record: id, code: current ? codeIssuesOf(standing, id) : [] },
  );
  return [...everyIssue(issues)]
    .filter((issue) => issue.id === id)
    .sort((a, b) => rankOf.get(a.kind)! - rankOf.get(b.kind)!);
}

/** How many of the records round one say how they stand. */
const mostAround = 500;
/** What it names, what names it, and then, where that is asked for, what rests
 * on those, the nearest first. */
function recordsRound(view: ArchitectureView, id: string, isFurther: boolean) {
  const round = new Set(view.edgesFrom(id).map((edge) => edge.to)),
    behind = new Set([id]);
  // A set goes on with what is added to it meanwhile.
  for (const next of behind)
    for (const { from } of view.edgesInto(next)) {
      if (round.size >= mostAround) return [...round].slice(0, mostAround);
      if (isFurther) behind.add(from);
      round.add(from);
    }
  return round;
}
/** States of a part that is not waited for. */
const gone = ["dropped", "disabled", "superseded"];
/** How a record stands and what to do with it next. Its links are read as
 * its page lists them, its faults as they are told there. */
export async function recordInVersion(
  source: PlanListSource,
  {
    id,
    revision,
    withFurther,
  }: {
    id: string;
    revision?: string | undefined;
    withFurther?: boolean;
  },
  signal: AbortSignal,
): Promise<RecordInVersion> {
  const { architecture, standing } = source;
  const issues = await recordIssues(source, { id, revision }, signal);
  const read = (await revisionView(architecture, revision))!;
  const { view, store } = read,
    { db } = store;
  const record = view.entity(id)!;
  const { root } = standing;
  const patterns = { ticketPatterns: await ticketPatterns(root) };
  if (storeActiveRevisionId(store) !== view.id || !id.startsWith("plan:"))
    return {
      waitsFor: [],
      waits: 0,
      asks: [],
      around: {},
      issues,
      ...patterns,
    };
  await orderStanding(standing, signal);
  const at = { root, storedGraph: true, designLoaded: true, signal } as const;
  const [{ states }, listed] = await Promise.all([
    planShownStates(at, [id.slice(5)]),
    listCodeLinks({ ...at, record: id }),
  ]);
  const version = openVersion(db)?.id;
  const entry =
    version === undefined ? undefined : versionEntry(db, version, id.slice(5));
  const ordered = db.prepare(
    "SELECT waits_for, waits, work FROM temp.ordered WHERE id = ?",
  );
  const row = ordered.get(id);
  const work = row?.work as RecordInVersion["work"];
  const waits = Number(row?.waits ?? 0);
  const names = row ? (JSON.parse(String(row.waits_for)) as string[]) : [];
  const named = (other: string) => ({
    id: other,
    name: view.entity(other)?.name ?? "",
  });
  const stateOf = standingOf(standing);
  const parts = view
    .edgesInto(id)
    .filter((edge) => edge.kind === "part-of" && !edge.unresolved)
    .map((edge) => edge.from);
  const shown = states.get(id.slice(5));
  const around = [...recordsRound(view, id, !!withFurther)].flatMap((other) => {
    const status = stateOf(other.slice(5));
    return status === undefined || other === id
      ? []
      : [{ id: other, kind: view.entity(other)?.kind ?? "", status }];
  });
  const before = questionsBefore(store, view, [
    ...around,
    { id, kind: record.kind, status: shown?.state ?? record.status },
  ]);
  const drift = driftAmong(db, [id, ...around.map((other) => other.id)]);
  const state = studioState(shown?.state ?? record.status, record.kind),
    answered =
      state === "undecided" &&
      (await answeredAbout(standing, [id.slice(5)], signal)).get(id.slice(5));
  const reworded =
    record.kind === "decision" &&
    !!(await planItemDetail({ ...at, item: id })).previousDecision;
  return {
    ...patterns,
    ...(version === undefined ? {} : { version }),
    ...(version !== undefined &&
    entry &&
    entry.state !== "dropped" &&
    entry.state !== "carried"
      ? {
          place: { version, group: entry.group, entry: entryDigest(entry) },
        }
      : {}),
    ...(work ? { work } : {}),
    waitsFor: names.map((item) => named("plan:" + item)),
    asks: before.get(id)!.map((item) => named("plan:" + item)),
    around: Object.fromEntries(
      around.map(({ id: other, status: state }) => {
        const waitsForAnswers = before.get(other)!;
        return [
          other,
          {
            state,
            ...(drift.has(other) ? { drift: true as const } : {}),
            ...(waitsForAnswers.length ? { waitsForAnswers } : {}),
          },
        ];
      }),
    ),
    waits,
    issues,
    ...(answered ? { answered } : {}),
    ...(drift.has(id) ? { drift: true as const } : {}),
    ...(shown
      ? {
          shown: {
            ...shown,
            state: studioState(shown.state, record.kind, version !== undefined),
          },
          next: recordNext({
            kind: record.kind,
            status: record.status,
            reworded,
            owner: record.owner,
            shown,
            version,
            work,
            waits,
            links: listed.links.map((link) => ({
              id: link.link.id,
              path: link.current?.path ?? link.link.symbol.path,
              name: link.current?.name ?? link.link.symbol.name,
              state: link.state,
              recordChanged: !!link.recordChanged,
            })),
            codeRead: standing.codeRead,
            reasonIn: (one) => versionEntry(db, one, id.slice(5))?.reason,
            issues,
            partsOnly: !!shown.partsOnly,
            openParts: parts.filter((part) => ordered.get(part)).map(named),
            otherParts: parts
              .filter((part) => {
                const state = stateOf(part.slice(5)) ?? "";
                return (
                  !ordered.get(part) &&
                  !doneStates.has(state) &&
                  !gone.includes(state)
                );
              })
              .map(named),
            hasParts: parts.length > 0,
            liveParts: parts.some(
              (part) => !gone.includes(stateOf(part.slice(5)) ?? ""),
            ),
            named,
          }),
        }
      : {}),
  };
}
