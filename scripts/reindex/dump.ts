// SPDX-License-Identifier: MIT
// Compares everything two graph stores hold, record by record (C-22): an
// incremental store with a cold index of the same tree, or two builds'
// cold indexes. Both must share the project id (symbol and link ids hash
// it).
//   node scripts/reindex/dump.ts <graph.db> <other graph.db>   (compare)
import { DatabaseSync } from "node:sqlite";

/** What names a link whatever its file's number is, `l` with its file `f`. */
const LINK =
  "f.path,CASE WHEN l.public IS NULL THEN l.id&16777215 END,l.public";
const LINK_FILE = "LEFT JOIN @.file f ON f.id=l.id>>24";
/** Every row of a graph by number, naming by path and public id what it
 * holds by number; one that names nothing shows as null. */
export const GRAPH_ROWS = {
  files: `f.path,m.text,f.hash,f.version,t.text,r.status,r.failure,r.parse_failed,r.symbols,r.diagnostics,r.facts
    FROM @.file f LEFT JOIN @.word m ON m.id=f.module LEFT JOIN @.source t ON t.id=f.id LEFT JOIN @.result r ON r.id=f.id`,
  symbols: `f.path,s.public,s.name,s.identity,k.text,s.start,s.stop,s.ordinal,s.key,s.data,s.place,n.rowid IS NULL
    FROM @.symbol s LEFT JOIN @.file f ON f.id=s.id>>24 LEFT JOIN @.word k ON k.id=s.kind LEFT JOIN @.note n ON n.rowid=s.id`,
  links: `${LINK},s.public,l.source IS NULL,t.public,l.target IS NULL,k.text,l.state,l.start,l.stop,l.name,l.data,d.link IS NULL,d.data
    FROM @.link l ${LINK_FILE} LEFT JOIN @.symbol s ON s.id=l.source LEFT JOIN @.symbol t ON t.id=l.target
    LEFT JOIN @.word k ON k.id=l.kind LEFT JOIN @.link_data d ON d.link=l.id`,
  members: `${LINK},s.public FROM @.candidate c LEFT JOIN @.link l ON l.id=c.link ${LINK_FILE} LEFT JOIN @.symbol s ON s.id=c.symbol`,
  uses: `${LINK},y.public,y.evidence,y.version_source FROM @.library_use u LEFT JOIN @.link l ON l.id=u.link ${LINK_FILE} LEFT JOIN @.library y ON y.id=u.library`,
  libraries:
    "public,ecosystem,unit,symbol,version,version_source,evidence FROM @.library",
  pairs: `a.path,b.path,p.dst IS NULL,k.text,p.state,p.links
    FROM @.file_pair p LEFT JOIN @.file a ON a.id=p.src LEFT JOIN @.file b ON b.id=p.dst LEFT JOIN @.word k ON k.id=p.kind`,
  notes: "s.public FROM @.note n LEFT JOIN @.symbol s ON s.id=n.rowid",
  decided:
    "f.path FROM @.link_data d LEFT JOIN @.link l ON l.id=d.link LEFT JOIN @.file f ON f.id=l.id>>24",
  factKeys: "k.key,f.path FROM @.fact_key k LEFT JOIN @.file f ON f.id=k.file",
  texts: "f.path FROM @.source t LEFT JOIN @.file f ON f.id=t.id",
  contexts: "path,body FROM @.graph_contexts",
};
export type StoreRows = Record<keyof typeof GRAPH_ROWS | "project", string[]>;

/** Set a temporary store's SQLite page cache without changing its graph schema or indexing path. */
export function setPageCache(path: string, pages: number) {
  if (!Number.isSafeInteger(pages) || pages < 0 || pages > 262144)
    throw Error("Cache size must be 0 to 262144 pages");
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA default_cache_size = ${pages}`);
  } finally {
    db.close();
  }
}

/**
 * Everything the graph at `path` holds, as sorted texts of one row each.
 * Without `versions`, the version of the module that made a file's record
 * reads "*": it differs between builds, and the record can repeat it.
 */
export function storeRows(
  path: string,
  { versions = true }: { versions?: boolean } = {},
): StoreRows {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec("BEGIN");
    const text = (value: unknown) =>
      value instanceof Uint8Array ? Buffer.from(value).toString("hex") : value;
    const project = db
      .prepare("SELECT value FROM graph_meta WHERE key='project'")
      .get()!.value as string;
    const rows = { project: [project] } as StoreRows;
    for (const [table, from] of Object.entries(GRAPH_ROWS)) {
      const select = db.prepare(`SELECT ${from.replaceAll("@", "main")}`);
      select.setReturnArrays(true);
      rows[table as keyof typeof GRAPH_ROWS] = Array.from(
        select.iterate() as unknown as Iterable<unknown[]>,
        (row) => {
          const version = table === "files" && !versions && (row[3] as string);
          return JSON.stringify(
            row.map((value) =>
              version && typeof value === "string"
                ? value.split(version).join("*")
                : text(value),
            ),
          );
        },
      ).sort();
    }
    return rows;
  } finally {
    db.close();
  }
}

/**
 * Differences between two dumps: per table, rows only in `a` and only in `b`
 * (at most `limit` of each shown), and the counts. Empty when identical.
 */
export function compareRows(
  a: Record<string, string[]>,
  b: Record<string, string[]>,
  limit = 5,
) {
  const differences: {
    table: string;
    onlyIncremental: number;
    onlyCold: number;
    examples: { incremental: string[]; cold: string[] };
  }[] = [];
  for (const table of Object.keys(a)) {
    const left = new Set(a[table]);
    const right = new Set(b[table] ?? []);
    const onlyA = a[table]!.filter((row) => !right.has(row));
    const onlyB = (b[table] ?? []).filter((row) => !left.has(row));
    if (onlyA.length || onlyB.length)
      differences.push({
        table,
        onlyIncremental: onlyA.length,
        onlyCold: onlyB.length,
        examples: {
          incremental: onlyA.slice(0, limit).map((row) => row.slice(0, 600)),
          cold: onlyB.slice(0, limit).map((row) => row.slice(0, 600)),
        },
      });
  }
  return differences;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [left, right] = process.argv.slice(2);
  const differences = compareRows(storeRows(left!), storeRows(right!));
  console.log(JSON.stringify(differences, null, 1));
  process.exitCode = differences.length ? 1 : 0;
}
