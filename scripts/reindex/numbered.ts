// SPDX-License-Identifier: MIT
// The rows of a graph stored by number (src/graph/numbered) as the rows
// dump.ts reads from the store in use, so compareRows shows whether two
// stores hold the same graph: each file's own result and each link as decided.
// Read with SQL of its own, not the store's code.
//   node scripts/reindex/numbered.ts <graph.db> <graph by number>   (compare)
import { hash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { compareRows, storeRows } from "./dump.ts";

type Rows = Record<string, string[]>;
type Row = Record<string, unknown>;

/** JSON text with every object's keys in order. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown): unknown =>
    item !== null && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : item,
  );
const json = (value: unknown): unknown =>
  value === null ? undefined : JSON.parse(value as string);
/** Text that UTF-8 has no form for is stored as its UTF-16 bytes. */
const plain = (value: unknown): unknown =>
  value instanceof Uint8Array ? Buffer.from(value).toString("utf16le") : value;
const hex = (kind: string, value: unknown) =>
  value === null
    ? null
    : `${kind}:${Buffer.from(value as Uint8Array).toString("hex")}`;

/** What the store in use derives from its rows, which dump.ts leaves out. */
const DERIVED = {
  graph_notes: "SELECT id FROM graph_notes",
  graph_rollup_files: "SELECT path,symbols FROM graph_rollup_files",
  graph_rollup_pairs: "SELECT src,dst,kind,class,n FROM graph_rollup_pairs",
};
/** The rows of the store in use, with bodies compared as values. */
export function comparableRows(path: string): Rows {
  const rows: Rows = {};
  for (const [table, lines] of Object.entries(storeRows(path)))
    rows[table] =
      table === "project"
        ? lines
        : lines.map((line) => {
            const row = JSON.parse(line) as Row;
            if (typeof row.body === "string") row.body = json(row.body);
            return canonical(row);
          });
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    for (const [table, sql] of Object.entries(DERIVED))
      rows[table] = db.prepare(sql).all().map(canonical);
  } finally {
    db.close();
  }
  return rows;
}

/** The same rows, from a graph stored by number. */
export function numberedRows(path: string): Rows {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const project = String(
      db.prepare("SELECT value FROM graph_meta WHERE key='project'").get()
        ?.value,
    );
    const rows: Rows = {
      graph_files: [],
      graph_parse_failures: [],
      graph_symbols: [],
      graph_links: [],
      project: [project],
    };
    const symbols = db.prepare(
      "SELECT s.*,w.text AS kind FROM symbol s JOIN word w ON w.id=s.kind WHERE s.id>>24=? ORDER BY s.id",
    );
    const links = db.prepare(
      `SELECT l.*,d.data AS decided,w.text AS kind,s.public AS sourceId,s.key AS sourceKey,t.public AS targetId
       FROM link l JOIN decided_link d ON d.id=l.id JOIN word w ON w.id=l.kind LEFT JOIN symbol s ON s.id=l.source LEFT JOIN symbol t ON t.id=l.target
       WHERE l.id>>24=? ORDER BY l.id`,
    );
    /** The id and kind of each link that has rows of its own. */
    const named = new Map<number, { link: string; kind: string }>();
    const range = (row: Row) => ({ start: row.start, end: row.stop });
    for (const file of db
      .prepare(
        `SELECT f.*,w.text AS module,s.text,r.status,r.failure,r.diagnostics,r.facts,r.parse_failed,r.symbols
         FROM file f JOIN word w ON w.id=f.module JOIN source s ON s.id=f.id JOIN result r ON r.id=f.id`,
      )
      .all()) {
      const { hash: digest, status } = file;
      const [path, module, version, text] = [
        plain(file.path),
        plain(file.module),
        plain(file.version),
        plain(file.text),
      ];
      const drafts = symbols.all(file.id!).map((row) => {
        const draft = {
          key: plain(row.key),
          name: plain(row.name),
          kind: row.kind,
          identity: plain(row.identity ?? row.name),
          range: range(row),
          data: json(row.data),
        };
        const id = hex("symbol", row.public);
        const { ordinal } = row;
        rows.graph_symbols!.push(
          canonical({
            id,
            file: path,
            // The store in use keeps the exact name in the body alone.
            name: Buffer.from(String(draft.name)).toString(),
            kind: row.kind,
            body: { ...draft, id, ordinal, file: path, module, status },
          }),
        );
        return draft;
      });
      if (drafts.length !== file.symbols) throw Error("Wrong symbol count");
      const parsed: unknown[] = [];
      for (const row of links.all(file.id!)) {
        const state = ["unresolved", "library", "resolved"][Number(row.state)]!;
        const position = Number(row.id) - Number(file.id) * 2 ** 24;
        const id =
          hex("link", row.public) ??
          `link:${hash("sha256", JSON.stringify(["v1", project, module, path, position]), "hex")}`;
        const { kind } = row;
        const sourceKey = plain(row.sourceKey);
        const targetName = plain(row.name);
        const body = {
          sourceKey,
          kind,
          targetName,
          range: range(row),
          data: json(row.data),
        };
        if (row.public === null) parsed.push(body);
        if (row.targetId === null && state !== "unresolved")
          named.set(Number(row.id), { link: id, kind: kind as string });
        rows.graph_links!.push(
          canonical({
            id,
            file: path,
            source: hex("symbol", row.sourceId),
            target: hex("symbol", row.targetId),
            kind,
            body: { ...body, data: json(row.decided) },
            module,
            origin: row.public === null ? "parse" : "analysis",
            resolution: state,
          }),
        );
      }
      const result = {
        status,
        failureKind: file.failure ?? undefined,
        diagnostics: json(file.diagnostics),
        symbols: drafts,
        links: parsed,
        data: json(file.facts),
      };
      const body = { path, text, hash: digest, module, version, result };
      rows.graph_files!.push(canonical({ path, body, status }));
      if (file.parse_failed)
        rows.graph_parse_failures!.push(
          canonical({ path, hash: digest, module, version }),
        );
    }
    rows.graph_candidates = db
      .prepare(
        "SELECT c.link,s.public FROM candidate c JOIN symbol s ON s.id=c.symbol",
      )
      .all()
      .map((row) =>
        canonical({
          ...named.get(Number(row.link)),
          symbol: hex("symbol", row.public),
        }),
      );
    rows.graph_library_targets = db
      .prepare(
        "SELECT u.link,k.state,l.* FROM library_use u JOIN link k ON k.id=u.link JOIN library l ON l.id=u.library",
      )
      .all()
      .map(({ link, state, public: id, ...library }) =>
        canonical({
          ...library,
          ...named.get(Number(link)),
          id: hex("library", id),
          role: state === 1 ? "target" : "candidate",
        }),
      );
    rows.graph_contexts = db
      .prepare("SELECT * FROM graph_contexts")
      .all()
      .map((row) => canonical({ ...row, body: json(row.body) }));
    rows.graph_notes = db
      .prepare("SELECT s.public FROM note n JOIN symbol s ON s.id=n.rowid")
      .all()
      .map((row) => canonical({ id: hex("symbol", row.public) }));
    rows.graph_rollup_files = db
      .prepare("SELECT f.path,r.symbols FROM result r JOIN file f ON f.id=r.id")
      .all()
      .map(canonical);
    rows.graph_rollup_pairs = db
      .prepare(
        `SELECT a.path AS src,b.path AS dst,w.text AS kind,p.state,p.links AS n
         FROM file_pair p JOIN file a ON a.id=p.src LEFT JOIN file b ON b.id=p.dst JOIN word w ON w.id=p.kind`,
      )
      .all()
      .map(({ state, ...row }) =>
        canonical({
          ...row,
          class: ["unresolved", "library", "resolved", "all-of"][Number(state)],
        }),
      );
    return rows;
  } finally {
    db.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [stored, numbered] = process.argv.slice(2);
  const a = comparableRows(stored!);
  const differences = compareRows(a, numberedRows(numbered!));
  const rows: Record<string, number> = {};
  for (const [table, lines] of Object.entries(a)) rows[table] = lines.length;
  console.log(JSON.stringify({ rows, differences }, null, 1));
  process.exitCode = differences.length ? 1 : 0;
}
