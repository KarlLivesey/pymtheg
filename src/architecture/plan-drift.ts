// SPDX-License-Identifier: MIT
/** Drift between the plan's connections and the code's.
 *
 * A planned connection is a link between two planning records (`plan:A`
 * depends-on `plan:B`, …). A code connection between two records is a graph
 * link with a known target set from one record's code to the other's, where a
 * record's code is its linked symbols with their members and nested symbols
 * (`plan-ownership.ts`). A pair keeps the direction of its code links: a
 * code kind between two code items (calls, uses-type, imports, extends,
 * implements) is met only by code running the planned way, while part-of
 * and planning kinds such as `satisfies` or `tests` are met either way.
 *
 * - `unplanned`: the code connects two records the plan does not.
 * - `missing`: the plan connects two records that both have code, and no
 *   graph link joins them while both sides' links are fully resolved.
 * - `unconfirmed`: as missing, but an unresolved graph link that could be
 *   the connection (`plan-drift-open.ts`), a call of an interface's or
 *   trait's member that the other side may answer, or a failed file, is in
 *   either side's code, so absence is not claimed. The reason names it. A
 *   planned `depends-on` with no code between its records is unconfirmed
 *   too (`notByCode`): a dependency need not be a code connection, so the
 *   code's silence neither confirms nor disproves it.
 * Records without current code are not drift: they are not built yet.
 *
 * Code links are read once in key order (see `plan-code.ts`): what drift
 * holds grows with the linked symbols and the code they own, as their
 * ownership is worked out a file at a time, never with the whole graph.
 * Symbol owners and the pairs found live in temporary tables, and the lists
 * are paged, so drift holds no pair in memory. */
import type { DatabaseSync as Database } from "node:sqlite";
import type { CodeLinkOptions, GraphSummary } from "./code-links-types.js";
import { withPlanInPieces } from "./plan-pieces.js";
import { planVersionsSchema, PlanVersionError } from "./plan-versions.js";
import { answeredMembers, dispatchedFrom } from "../graph/command-possible.js";
import * as graphStore from "../graph/store.js";
import { ownedSymbolsOf } from "./plan-ownership.js";
import {
  couldReach,
  openLink,
  openReason,
  type OpenLink,
  type RecordCode,
  recordCode,
} from "./plan-drift-open.js";
import { codeKinds as codeRecordKinds } from "./plan-status.js";
import type { GraphLink, GraphSymbol } from "../graph/types.js";

export interface DriftPair {
  from: string;
  to: string;
}
export interface PlanDrift {
  schema: typeof planVersionsSchema;
  revision: string;
  /** Planned connections between records that both have current code. */
  compared: number;
  unplanned: (DriftPair & {
    /** The planned connection kinds the code shows between them (see
     * `connectionKinds`); empty when it shows only general links. */
    kinds: string[];
    /** Up to three code links that make the connection. */
    via: {
      from: string;
      to: string;
      path: string;
      kind: string;
      sourceId?: string;
    }[];
  })[];
  /** `codeKinds`: present when the records are connected in code, but not
   * by a link of the planned kind (the kinds the code does show).
   * `codeRunsOtherWay`: the code makes the planned kind of connection, but
   * from `to` to `from`. */
  missing: (DriftPair & {
    kind: string;
    codeKinds?: string[];
    codeRunsOtherWay?: true;
  })[];
  unconfirmed: (DriftPair & {
    kind: string;
    reason: string;
    /** A dependency the code cannot show: nothing connects the records. */
    notByCode?: true;
    /** A call that is resolved, to an interface's or trait's member: whether
     * it runs `to`'s code is known only as it runs, by no index. */
    byInterface?: true;
    codeKinds?: string[];
    codeRunsOtherWay?: true;
  })[];
  /** Each list above is one page (`offset`, `limit`); these are their sizes. */
  unplannedTotal: number;
  missingTotal: number;
  unconfirmedTotal: number;
  offset: number;
  limit: number;
  graph: GraphSummary | null;
}
export interface PlanDriftInput extends CodeLinkOptions {
  /** Include the indexed declaration behind each example for source previews. */
  includeSourceIds?: boolean;
  /** The page of each list (default 0 and 100). */
  offset?: number;
  limit?: number;
}

/** Each list cut to the requested page, with its size kept. */
function paged(result: PlanDrift): PlanDrift {
  const cut = <T>(list: T[]) =>
    list.slice(result.offset, result.offset + result.limit);
  return {
    ...result,
    unplanned: cut(result.unplanned),
    missing: cut(result.missing),
    unconfirmed: cut(result.unconfirmed),
    unplannedTotal: result.unplanned.length,
    missingTotal: result.missing.length,
    unconfirmedTotal: result.unconfirmed.length,
  };
}

/** How the code meets each planned connection kind:
 * - calls, uses-type, imports, extends, implements: between two code items,
 *   a code link of that kind; to or from a planning record (a requirement,
 *   a component), any code connection;
 * - part-of (a record's parent): containment (a member of the parent's code)
 *   or use either way, so any code connection with the whole or with
 *   another part of it;
 * - any other kind (depends-on, satisfies, tests, supersedes, supports):
 *   any code connection. */
const byCodeKind = new Set([
  "calls",
  "uses-type",
  "imports",
  "extends",
  "implements",
]);
const typeKinds = new Set([
  "class",
  "interface",
  "struct",
  "enum",
  "union",
  "trait",
  "type",
]);
/** The planned connection kinds one graph link shows, by the graph's
 * language-independent link kinds: a reference counts as using a type when
 * its target is a type declaration. */
export function connectionKinds(
  kind: string,
  target: GraphSymbol | undefined,
): string[] {
  switch (kind) {
    case "calls":
      return ["calls"];
    case "types":
      return ["uses-type"];
    case "references":
      return target && typeKinds.has(target.kind) ? ["uses-type"] : [];
    case "imports":
      return ["imports"];
    case "extends":
    case "embeds":
      return ["extends"];
    case "implements":
      return ["implements"];
    case "contains":
    case "receiver":
      return ["part-of"];
    default:
      return [];
  }
}

const targets = (link: GraphLink) =>
  link.resolution !== "resolved"
    ? []
    : link.targetId
      ? [link.targetId]
      : link.candidates.map((c) => c.id);

/** The symbols of all of these, with a pause before each record's. */
function* inPieces(
  linked: readonly { symbols: readonly GraphSymbol[] }[],
  pause: () => void,
) {
  for (const { symbols } of linked) {
    pause();
    yield* symbols;
  }
}
/** The planned connections as they were copied. */
function* plannedCopies(db: Database) {
  const page = db.prepare(
    "SELECT place, a, b, kind FROM temp.drift_planned WHERE place > ? ORDER BY place LIMIT 256",
  );
  for (let after = 0; ; ) {
    const rows = page.all(after);
    for (const { a, b, kind } of rows)
      yield { from: String(a), to: String(b), kind: String(kind) };
    if (rows.length < 256) return;
    after = Number(rows.at(-1)!.place);
  }
}

/** The most calls of records that drift keeps at once: some megabytes. */
const CALLS_KEPT = 50_000;

/** Test seam: drift walks every planned connection, as it did before it
 * read only those from records with code; the answer is the same. */
export const driftHooks = { everyConnection: false };

export async function planDrift(
  input: PlanDriftInput = {},
): Promise<PlanDrift> {
  const offset = input.offset ?? 0,
    limit = input.limit ?? 100;
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 1000
  )
    throw new PlanVersionError(
      "invalid-input",
      "offset must be a whole number from 0 and limit from 1 to 1000.",
    );
  return withPlanInPieces(input, (store, snapshot, code, pause) => {
    const result: PlanDrift = {
      schema: planVersionsSchema,
      revision: snapshot.revision,
      compared: 0,
      unplanned: [],
      missing: [],
      unconfirmed: [],
      unplannedTotal: 0,
      missingTotal: 0,
      unconfirmedTotal: 0,
      offset,
      limit,
      graph: code.summary,
    };
    const { graph, view } = code;
    if (!graph || !view) return paged(result);
    const db = store.db;
    // Scratch tables on the connection's temporary database (spilled to disk
    // when large): which record owns each symbol, which records have code,
    // and the record pairs the code connects.
    db.exec(
      "CREATE TEMP TABLE drift_owner (symbol TEXT NOT NULL, record TEXT NOT NULL, rank INTEGER NOT NULL, PRIMARY KEY (symbol, record));" +
        "CREATE INDEX temp.drift_owner_record ON drift_owner (record, symbol);" +
        "CREATE TEMP TABLE drift_record (record TEXT PRIMARY KEY, code_kind INTEGER NOT NULL, uncertain TEXT);" +
        "CREATE TEMP TABLE drift_open (record TEXT NOT NULL, body TEXT NOT NULL);" +
        "CREATE INDEX temp.drift_open_record ON drift_open (record);" +
        "CREATE TEMP TABLE drift_gap (list TEXT NOT NULL, body TEXT NOT NULL);" +
        "CREATE TEMP TABLE drift_seen (a TEXT NOT NULL, b TEXT NOT NULL, kind TEXT NOT NULL, PRIMARY KEY (a, b, kind));" +
        // kinds: every kind shown; ab/ba: whether code runs a→b or b→a,
        // and the kinds it shows that way.
        "CREATE TEMP TABLE drift_pair (a TEXT NOT NULL, b TEXT NOT NULL, origin TEXT NOT NULL, other TEXT NOT NULL, via TEXT NOT NULL, kinds TEXT NOT NULL, ab TEXT, ba TEXT, planned INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (a, b));" +
        "CREATE TEMP TABLE drift_planned (place INTEGER PRIMARY KEY, a TEXT NOT NULL, b TEXT NOT NULL, kind TEXT NOT NULL);" +
        "CREATE TEMP TABLE drift_parent (record TEXT PRIMARY KEY, parent TEXT NOT NULL);" +
        "CREATE INDEX temp.drift_parent_parent ON drift_parent (parent);",
    );
    try {
      const own = db.prepare(
        "INSERT INTO drift_owner VALUES (?, ?, ?) ON CONFLICT (symbol, record) DO UPDATE SET rank = MAX(rank, excluded.rank)",
      );
      // A symbol's owners are the records of its highest rank: a code-kind
      // record (module, type, function, …) before a design record
      // (requirement, decision, …), and within each, a direct link before
      // holding it as a member or nested symbol. So a requirement linked to
      // a function's code does not take that code's connections.
      const ownersQuery = db.prepare(
        "SELECT record FROM drift_owner o WHERE symbol = ? AND rank = (SELECT MAX(rank) FROM drift_owner WHERE symbol = o.symbol) ORDER BY record",
      );
      // Two records that link the same symbol directly are the same code.
      const shareCode = db.prepare(
        "SELECT 1 FROM drift_owner x JOIN drift_owner y ON y.symbol = x.symbol WHERE x.record = ? AND y.record = ? AND x.rank % 2 = 1 AND y.rank % 2 = 1 LIMIT 1",
      );
      const ownersOf = (symbol: string) =>
        ownersQuery.all(symbol).map((r) => String(r.record));
      const hasCode = db.prepare(
        "INSERT INTO drift_record (record, code_kind) VALUES (?, ?) ON CONFLICT DO NOTHING",
      );
      const markUncertain = db.prepare(
        "UPDATE drift_record SET uncertain = ? WHERE record = ? AND uncertain IS NULL",
      );
      // Each linked symbol decoded once, however many records link it.
      const decoded = new Map<string, GraphSymbol | undefined>();
      const symbolOf = (id: string) => {
        if (!decoded.has(id)) decoded.set(id, graphStore.getSymbol(graph, id));
        return decoded.get(id);
      };
      const symbolsOf = (links: { graphId: string | null }[]) =>
        links
          .flatMap((l) => (l.graphId ? [symbolOf(l.graphId)] : []))
          .filter((s): s is GraphSymbol => !!s);
      // Each record's linked symbols, then what each owns, worked out a
      // file at a time (each file's symbols read once); both passes walk it.
      const linked: { record: string; symbols: GraphSymbol[] }[] = [];
      for (const { record, links } of code.records()) {
        pause();
        linked.push({ record, symbols: symbolsOf(links) });
      }
      const ownedOnce = ownedSymbolsOf(graph, inPieces(linked, pause));
      const owned = (symbol: GraphSymbol) => ownedOnce.get(symbol.id)!;
      // Pass 1: each record's code. A symbol linked directly belongs to that
      // record first; members and nested symbols to the record that holds them.
      for (const { record, symbols } of linked) {
        pause();
        if (!symbols.length) continue;
        // Read the kind once for ownership ranks and reuse it when
        // checking the direction of planned connections.
        const isCode = codeRecordKinds.has(
          snapshot.records.progressFacts(record)?.kind ?? "",
        );
        const memberRank = isCode ? 2 : 0;
        hasCode.run(record, Number(isCode));
        for (const symbol of symbols) {
          if (view.fileStatus(symbol.file)?.status !== "clean")
            markUncertain.run(`${symbol.file} did not parse cleanly`, record);
          own.run(symbol.id, record, memberRank + 1);
          for (const s of owned(symbol))
            if (s.id !== symbol.id) {
              // Reuse the members and nested symbols already held by ownedOnce
              // when following links and checking planned connections.
              decoded.set(s.id, s);
              own.run(s.id, record, memberRank);
            }
        }
      }
      // Pass 2: the graph links leaving each record's own code.
      const pairOf = db.prepare(
        "SELECT via, kinds, ab, ba FROM drift_pair WHERE a = ? AND b = ?",
      );
      const addPair = db.prepare(
        "INSERT INTO drift_pair (a, b, origin, other, via, kinds, ab, ba) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      );
      const setPair = db.prepare(
        "UPDATE drift_pair SET via = ?, kinds = ?, ab = ?, ba = ? WHERE a = ? AND b = ?",
      );
      // Unresolved links are kept per record; each planned connection asks
      // whether one of them could be it.
      const addOpen = db.prepare("INSERT INTO drift_open VALUES (?, ?)");
      for (const { record, symbols } of linked) {
        pause();
        for (const symbol of symbols)
          for (const source of owned(symbol)) {
            if (!ownersOf(source.id).includes(record)) continue;
            for (const link of graphStore.outgoing(graph, source.id)) {
              // A call of a trait's method may run an impl's: open for those.
              const before = dispatchedFrom(link);
              if (link.resolution === "unresolved" || before)
                addOpen.run(
                  record,
                  JSON.stringify(
                    before
                      ? {
                          ...openLink({ ...link, data: before }),
                          dispatched: true,
                        }
                      : openLink(link),
                  ),
                );
              for (const target of targets(link))
                for (const other of ownersOf(target)) {
                  if (other === record) continue;
                  const [a, b] =
                    record < other ? [record, other] : [other, record];
                  const targetSymbol = symbolOf(target);
                  const step = {
                    from: source.identity,
                    ...(input.includeSourceIds ? { sourceId: source.id } : {}),
                    to: targetSymbol?.identity ?? target,
                    path: link.file,
                    kind: link.kind,
                  };
                  const supported = connectionKinds(link.kind, targetSymbol);
                  const forward = record === a;
                  // This link's way: present, with its kinds added.
                  const way = (stored: unknown) =>
                    JSON.stringify(
                      [
                        ...new Set([
                          ...(typeof stored === "string"
                            ? (JSON.parse(stored) as string[])
                            : []),
                          ...supported,
                        ]),
                      ].sort(),
                    );
                  const row = pairOf.get(a, b);
                  if (!row)
                    addPair.run(
                      a,
                      b,
                      record,
                      other,
                      JSON.stringify([step]),
                      JSON.stringify(supported),
                      forward ? way(null) : null,
                      forward ? null : way(null),
                    );
                  else {
                    const via = JSON.parse(String(row.via)) as unknown[];
                    const prior = forward ? row.ab : row.ba;
                    const along = way(prior);
                    // Once the examples are full, only a new direction or
                    // kind can change the pair. Even [] adds a direction.
                    if (via.length < 3) via.push(step);
                    else if (along === prior) continue;
                    const kinds = JSON.parse(String(row.kinds)) as string[];
                    setPair.run(
                      JSON.stringify(via),
                      JSON.stringify(
                        [...new Set([...kinds, ...supported])].sort(),
                      ),
                      forward ? along : (row.ab as string | null),
                      forward ? (row.ba as string | null) : along,
                      a,
                      b,
                    );
                  }
                }
            }
          }
      }
      // Planned connections between records that both have code.
      const coded = db.prepare(
        "SELECT uncertain, code_kind FROM drift_record WHERE record = ?",
      );
      // Only a record with code can give one, and only a record with code
      // is in a code pair (a sibling met through its whole): the planned
      // connections from those records, in plan order, are every one the
      // passes below use.
      const connectionsFromCode = () =>
        driftHooks.everyConnection
          ? snapshot.records.planned()
          : snapshot.records.plannedFrom(
              db
                .prepare("SELECT record FROM drift_record ORDER BY record")
                .all()
                .map((r) => String(r.record)),
            );
      const sameCode =
        "SELECT ? AS r UNION SELECT y.record FROM drift_owner x JOIN drift_owner y ON y.symbol = x.symbol WHERE x.record = ? AND x.rank % 2 = 1 AND y.rank % 2 = 1";
      const pairsBetween = db.prepare(
        `WITH f(r) AS (${sameCode}), t(r) AS (${sameCode}) SELECT p.a, p.b, p.kinds, CASE WHEN p.a = f.r AND p.b = t.r THEN p.ab ELSE p.ba END AS along FROM drift_pair p JOIN f JOIN t ON (p.a = f.r AND p.b = t.r) OR (p.a = t.r AND p.b = f.r) ORDER BY p.rowid`,
      );
      const markPlanned = db.prepare(
        "UPDATE drift_pair SET planned = 1 WHERE a = ? AND b = ?",
      );
      const addGap = db.prepare(
        "INSERT INTO drift_gap (list, body) VALUES (?, ?)",
      );
      const firstSeen = db.prepare(
        "INSERT INTO drift_seen VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
      );
      const openOf = db.prepare(
        "SELECT body FROM drift_open WHERE record = ? ORDER BY rowid",
      );
      const ownedBy = db.prepare(
        "SELECT symbol FROM drift_owner WHERE record = ?",
      );
      // The code of the records in the latest planned connections.
      const codes = new Map<string, RecordCode>();
      const codeOf = (record: string) => {
        let found = codes.get(record);
        if (!found) {
          found = recordCode(
            ownedBy
              .all(record)
              .flatMap((r) => symbolOf(String(r.symbol)) ?? []),
          );
          if (codes.size >= 16) codes.delete(codes.keys().next().value!);
          codes.set(record, found);
        }
        return found;
      };
      /** The first unresolved link in `source`'s code that could be a
       * planned `kind` connection to `target`'s code, as a reason. */
      const openGap = (link: Parameters<typeof openReason>[0]) => ({
        reason: openReason(link),
        ...(link.dispatched ? { byInterface: true as const } : {}),
      });
      const blocking = (source: string, target: string, planned: string) => {
        for (const row of openOf.iterate(source)) {
          const link = JSON.parse(String(row.body)) as OpenLink;
          if (couldReach(link, planned, codeOf(target))) return openGap(link);
        }
        return planned === "calls" || planned === "general"
          ? answered(source, target)
          : undefined;
      };
      // What the code of the latest records calls, by target, and the names
      // of that: many connections ask about the same few records.
      type Called = Parameters<typeof openReason>[0];
      const calling = new Map<
        string,
        { calls: Map<string, Called>; names: Set<string | undefined> }
      >();
      let callsKept = 0;
      const callsOf = (record: string) => {
        let found = calling.get(record);
        if (found) calling.delete(record);
        else {
          const calls = new Map<string, Called>();
          for (const row of ownedBy.all(record)) {
            const id = String(row.symbol);
            if (!ownersOf(id).includes(record)) continue;
            for (const link of graphStore.outgoing(graph, id, "calls")) {
              const { kind, targetName, file } = link;
              const call = { kind, targetName, file };
              for (const target of targets(link))
                if (!calls.has(target)) calls.set(target, call);
            }
          }
          found = {
            calls,
            names: new Set([...calls.keys()].map((id) => symbolOf(id)?.name)),
          };
          callsKept += calls.size;
        }
        // The latest last; the oldest go first.
        calling.set(record, found);
        for (const [oldest, { calls }] of calling) {
          if (callsKept <= CALLS_KEPT || oldest === record) break;
          calling.delete(oldest);
          callsKept -= calls.size;
        }
        return found;
      };
      /** A call in `source`'s code of an interface's member that `target`'s
       * code may answer, as a reason. The call is resolved, to the member:
       * which code runs is known only as it runs. */
      const answered = (source: string, target: string) => {
        const { calls, names } = callsOf(source);
        for (const row of ownedBy.all(target)) {
          const symbol = symbolOf(String(row.symbol));
          if (!symbol || !names.has(symbol.name)) continue;
          for (const member of answeredMembers(graph, symbol)) {
            const link = calls.get(member);
            if (link) return openGap({ ...link, dispatched: true });
          }
        }
        return undefined;
      };
      // Read once, to a copy that is gone through a page at a time: a query
      // that is still open keeps the plan from being saved.
      const copy = db.prepare(
        "INSERT INTO drift_planned VALUES (NULL, ?, ?, ?)",
      );
      for (const { from, to, kind } of connectionsFromCode())
        copy.run(from, to, kind);
      pause();
      // Each part's whole, so a part can be met through its siblings.
      db.exec(
        "INSERT INTO drift_parent SELECT a, b FROM drift_planned WHERE kind = 'part-of' ORDER BY place ON CONFLICT DO NOTHING",
      );
      const throughSibling = db.prepare(
        "SELECT 1 FROM drift_parent s JOIN drift_pair p ON (p.a = ? AND p.b = s.record) OR (p.b = ? AND p.a = s.record) WHERE s.parent = ? AND s.record <> ? LIMIT 1",
      );
      // Every planned connection, a record's parent as "part-of".
      for (const { from, to, kind } of plannedCopies(db)) {
        pause();
        const fromCode = coded.get(from),
          toCode = to === from ? undefined : coded.get(to);
        if (!fromCode || !toCode) continue;
        // A code kind between two code items needs a connection of that
        // kind running from `from` to `to`; to or from a planning record (a
        // requirement, a component) it is a planning relation, met like a
        // general kind (depends-on, supports, …) by any code connection
        // either way.
        const planned =
          byCodeKind.has(kind) && fromCode.code_kind && toCode.code_kind
            ? kind
            : "general";
        // Each connection once: a directional one per direction.
        const [a, b] =
          planned !== "general" || from < to ? [from, to] : [to, from];
        if (!firstSeen.run(a, b, kind).changes) continue;
        result.compared++;
        // The code pairs between the two records, or records linked to the
        // same code as either of them (the same code, whoever owns it).
        const rows = pairsBetween.all(from, from, to, to);
        // The code a directional connection plans is the code running its way.
        const along = rows.filter(
          (r) => planned === "general" || typeof r.along === "string",
        );
        for (const r of along) markPlanned.run(String(r.a), String(r.b));
        const row = rows.length ? rows[0] : undefined;
        const codeKinds = [
          ...new Set(
            rows.flatMap((r) => JSON.parse(String(r.kinds)) as string[]),
          ),
        ].sort();
        if (
          planned === "general"
            ? row
            : along.some((r) =>
                (JSON.parse(String(r.along)) as string[]).includes(kind),
              )
        )
          continue;
        // Records linked to the same code are connected in any planned way.
        if (shareCode.get(from, to)) continue;
        // A part used by, or using, another part of the same whole is part
        // of it in the code.
        if (kind === "part-of" && throughSibling.get(from, from, to, from))
          continue;
        // An unresolved link could make the connection only from its own
        // end: a directional kind runs from `from` to `to`, a general one
        // either way.
        const failed = (fromCode.uncertain ?? toCode.uncertain) as
          | string
          | null;
        const uncertain =
          (failed === null ? undefined : { reason: failed }) ??
          blocking(from, to, planned) ??
          (planned === "general" ? blocking(to, from, planned) : undefined);
        // A dependency need not be a code connection: no code between the
        // records neither confirms nor disproves it.
        const notByCode = !uncertain && !row && kind === "depends-on";
        const gap =
          uncertain ??
          (notByCode
            ? {
                reason:
                  "no code connects them, and a dependency need not be a code connection",
              }
            : undefined);
        // The code makes the planned kind of connection, but the other way.
        const otherWay =
          planned !== "general" &&
          rows.some((r) =>
            (JSON.parse(String(r.kinds)) as string[]).includes(kind),
          );
        const shown = {
          ...(row ? { codeKinds } : {}),
          ...(otherWay ? { codeRunsOtherWay: true } : {}),
        };
        addGap.run(
          gap ? "unconfirmed" : "missing",
          JSON.stringify({
            from,
            to,
            kind,
            ...gap,
            ...(notByCode ? { notByCode: true } : {}),
            ...shown,
          }),
        );
      }
      const gaps = (list: string) => ({
        total: Number(
          db
            .prepare("SELECT COUNT(*) AS n FROM drift_gap WHERE list = ?")
            .get(list)?.n ?? 0,
        ),
        items: db
          .prepare(
            "SELECT body FROM drift_gap WHERE list = ? ORDER BY rowid LIMIT ? OFFSET ?",
          )
          .all(list, limit, offset)
          .map((r) => JSON.parse(String(r.body)) as never),
      });
      const missing = gaps("missing"),
        unconfirmed = gaps("unconfirmed");
      const unplannedTotal = Number(
        db
          .prepare("SELECT COUNT(*) AS n FROM drift_pair WHERE planned = 0")
          .get()?.n ?? 0,
      );
      const unplanned = db
        .prepare(
          "SELECT origin, other, via, kinds FROM drift_pair WHERE planned = 0 ORDER BY rowid LIMIT ? OFFSET ?",
        )
        .all(limit, offset)
        .map((r) => ({
          from: String(r.origin),
          to: String(r.other),
          kinds: JSON.parse(String(r.kinds)) as string[],
          via: JSON.parse(
            String(r.via),
          ) as PlanDrift["unplanned"][number]["via"],
        }));
      return {
        ...result,
        unplanned,
        unplannedTotal,
        missing: missing.items,
        missingTotal: missing.total,
        unconfirmed: unconfirmed.items,
        unconfirmedTotal: unconfirmed.total,
      };
    } finally {
      db.exec(
        "DROP TABLE IF EXISTS temp.drift_owner; DROP TABLE IF EXISTS temp.drift_record; DROP TABLE IF EXISTS temp.drift_open; DROP TABLE IF EXISTS temp.drift_pair; DROP TABLE IF EXISTS temp.drift_parent; DROP TABLE IF EXISTS temp.drift_planned; DROP TABLE IF EXISTS temp.drift_seen; DROP TABLE IF EXISTS temp.drift_gap;",
      );
    }
  });
}
