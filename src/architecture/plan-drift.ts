// SPDX-License-Identifier: MIT
/** Drift between the plan's connections and the code's.
 *
 * A planned connection is a link between two planning records (`plan:A`
 * depends-on `plan:B`, …). A code connection between two records is a graph
 * link with a known target set from one record's code to the other's, where a
 * record's code is its linked symbols with their members and nested symbols
 * (`plan-ownership.ts`). Pairs are compared without direction, because planning
 * kinds such as `satisfies` or `tests` can point either way.
 *
 * - `unplanned`: the code connects two records the plan does not.
 * - `missing`: the plan connects two records that both have code, and no
 *   graph link joins them while both sides' links are fully resolved.
 * - `unconfirmed`: as missing, but an unresolved graph link or a failed file
 *   on either side could be the connection, so absence is not claimed.
 * Records without current code are not drift: they are not built yet.
 *
 * Code links are streamed in key order twice (see `plan-code.ts`); symbol
 * ownership and the pairs found live in temporary tables, and the lists are
 * paged, so drift holds neither every link nor every pair in memory. */
import type { CodeLinkOptions, GraphSummary } from "./code-links-types.js";
import { withPlan } from "./plan-versions-store.js";
import { planVersionsSchema, PlanVersionError } from "./plan-versions.js";
import * as graphStore from "../graph/store.js";
import { ownedSymbols } from "./plan-ownership.js";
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
    /** Up to three code links that make the connection. */
    via: { from: string; to: string; path: string; kind: string }[];
  })[];
  missing: (DriftPair & { kind: string })[];
  unconfirmed: (DriftPair & { kind: string; reason: string })[];
  /** Each list above is one page (`offset`, `limit`); these are their sizes. */
  unplannedTotal: number;
  missingTotal: number;
  unconfirmedTotal: number;
  offset: number;
  limit: number;
  graph: GraphSummary | null;
}
export interface PlanDriftInput extends CodeLinkOptions {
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

const targets = (link: GraphLink) =>
  link.resolution !== "resolved"
    ? []
    : link.targetId
      ? [link.targetId]
      : link.candidates.map((c) => c.id);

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
  return withPlan(input, false, (store, snapshot, code) => {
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
      "CREATE TEMP TABLE drift_owner (symbol TEXT NOT NULL, record TEXT NOT NULL, direct INTEGER NOT NULL, PRIMARY KEY (symbol, record));" +
        "CREATE TEMP TABLE drift_record (record TEXT PRIMARY KEY, uncertain TEXT);" +
        "CREATE TEMP TABLE drift_pair (a TEXT NOT NULL, b TEXT NOT NULL, origin TEXT NOT NULL, other TEXT NOT NULL, via TEXT NOT NULL, planned INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (a, b));",
    );
    try {
      const own = db.prepare(
        "INSERT INTO drift_owner VALUES (?, ?, ?) ON CONFLICT (symbol, record) DO UPDATE SET direct = MAX(direct, excluded.direct)",
      );
      // A symbol's owners: every record that links it directly, or, when
      // none does, every record whose linked symbol holds it.
      const ownersQuery = db.prepare(
        "SELECT record FROM drift_owner o WHERE symbol = ? AND direct = (SELECT MAX(direct) FROM drift_owner WHERE symbol = o.symbol) ORDER BY record",
      );
      const ownersOf = (symbol: string) =>
        ownersQuery.all(symbol).map((r) => String(r.record));
      const hasCode = db.prepare(
        "INSERT INTO drift_record (record) VALUES (?) ON CONFLICT DO NOTHING",
      );
      const markUncertain = db.prepare(
        "UPDATE drift_record SET uncertain = ? WHERE record = ? AND uncertain IS NULL",
      );
      const symbolsOf = (links: { graphId: string | null }[]) =>
        links
          .flatMap((l) =>
            l.graphId ? [graphStore.getSymbol(graph, l.graphId)] : [],
          )
          .filter((s): s is GraphSymbol => !!s);
      // Pass 1: each record's code. A symbol linked directly belongs to that
      // record first; members and nested symbols to the record that holds them.
      for (const { record, links } of code.records()) {
        const symbols = symbolsOf(links);
        if (!symbols.length) continue;
        hasCode.run(record);
        for (const symbol of symbols) {
          if (view.fileStatus(symbol.file)?.status !== "clean")
            markUncertain.run(`${symbol.file} did not parse cleanly`, record);
          own.run(symbol.id, record, 1);
          for (const s of ownedSymbols(graph, symbol))
            if (s.id !== symbol.id) own.run(s.id, record, 0);
        }
      }
      // Pass 2: the graph links leaving each record's own code.
      const pairOf = db.prepare(
        "SELECT via FROM drift_pair WHERE a = ? AND b = ?",
      );
      const addPair = db.prepare(
        "INSERT INTO drift_pair (a, b, origin, other, via) VALUES (?, ?, ?, ?, ?)",
      );
      const setVia = db.prepare(
        "UPDATE drift_pair SET via = ? WHERE a = ? AND b = ?",
      );
      for (const { record, links } of code.records())
        for (const symbol of symbolsOf(links))
          for (const source of ownedSymbols(graph, symbol)) {
            if (!ownersOf(source.id).includes(record)) continue;
            for (const link of graphStore.outgoing(graph, source.id)) {
              if (link.resolution === "unresolved")
                markUncertain.run(
                  `an unresolved ${link.kind} to ${link.targetName} in ${link.file}`,
                  record,
                );
              for (const target of targets(link))
                for (const other of ownersOf(target)) {
                  if (other === record) continue;
                  const [a, b] =
                    record < other ? [record, other] : [other, record];
                  const step = {
                    from: source.identity,
                    to: graphStore.getSymbol(graph, target)?.identity ?? target,
                    path: link.file,
                    kind: link.kind,
                  };
                  const row = pairOf.get(a, b);
                  if (!row)
                    addPair.run(a, b, record, other, JSON.stringify([step]));
                  else {
                    const via = JSON.parse(String(row.via)) as unknown[];
                    if (via.length < 3)
                      setVia.run(JSON.stringify([...via, step]), a, b);
                  }
                }
            }
          }
      // Planned connections between records that both have code.
      const coded = db.prepare(
        "SELECT uncertain FROM drift_record WHERE record = ?",
      );
      const markPlanned = db.prepare(
        "UPDATE drift_pair SET planned = 1 WHERE a = ? AND b = ?",
      );
      const seen = new Set<string>();
      for (const item of snapshot.plan.items)
        for (const link of item.links) {
          const from = "plan:" + item.id,
            to = link.target;
          const fromCode = coded.get(from),
            toCode = to === from ? undefined : coded.get(to);
          if (!fromCode || !toCode) continue;
          const [a, b] = from < to ? [from, to] : [to, from];
          if (seen.has(a + "\n" + b)) continue;
          seen.add(a + "\n" + b);
          result.compared++;
          if (markPlanned.run(a, b).changes) continue;
          const reason = (fromCode.uncertain ?? toCode.uncertain) as
            | string
            | null;
          if (reason)
            result.unconfirmed.push({ from, to, kind: link.kind, reason });
          else result.missing.push({ from, to, kind: link.kind });
        }
      const unplannedTotal = Number(
        db
          .prepare("SELECT COUNT(*) AS n FROM drift_pair WHERE planned = 0")
          .get()?.n ?? 0,
      );
      const unplanned = db
        .prepare(
          "SELECT origin, other, via FROM drift_pair WHERE planned = 0 ORDER BY rowid LIMIT ? OFFSET ?",
        )
        .all(limit, offset)
        .map((r) => ({
          from: String(r.origin),
          to: String(r.other),
          via: JSON.parse(
            String(r.via),
          ) as PlanDrift["unplanned"][number]["via"],
        }));
      const page = paged(result);
      return { ...page, unplanned, unplannedTotal };
    } finally {
      db.exec(
        "DROP TABLE IF EXISTS temp.drift_owner; DROP TABLE IF EXISTS temp.drift_record; DROP TABLE IF EXISTS temp.drift_pair;",
      );
    }
  });
}
