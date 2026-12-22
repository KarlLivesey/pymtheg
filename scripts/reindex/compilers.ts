// SPDX-License-Identifier: MIT
// What a first index's links become when the native TypeScript compiler is
// asked in place of 5.9's checker (PYMTHEG_TYPESCRIPT=7.1). Indexes <root>
// with each, one after the other, and compares the two stores link by link:
// a table by kind of link, then the links with another target. Exits 1 when
// there are any, or when a link is in one store alone and not `implements`.
//   node scripts/reindex/compilers.ts <root> [--dist DIR] [--show N]
//   node scripts/reindex/compilers.ts --stores <5.9.sqlite> <7.1.sqlite>
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    dist: { type: "string", default: "dist" },
    show: { type: "string", default: "10" },
    stores: { type: "boolean", default: false },
  },
});
const [root, other] = positionals;
if (!root || values.stores !== (other !== undefined))
  throw Error("Use: compilers.ts ROOT, or compilers.ts --stores A B");

type Link = {
  kind: string;
  at: string;
  targets: string;
  reason: string;
};
const LINKS = `SELECT l.id, f.path, k.text AS kind, l.name, l.start, l.stop, s.key AS source, l.data AS data, d.data AS more,
  (SELECT p.path || '#' || t.key FROM symbol t JOIN file p ON p.id = t.id >> 24 WHERE t.id = l.target) AS target
  FROM link l JOIN file f ON f.id = l.id >> 24 LEFT JOIN word k ON k.id = l.kind
  LEFT JOIN symbol s ON s.id = l.source LEFT JOIN link_data d ON d.link = l.id ORDER BY l.id`;
const MEMBERS = `SELECT c.link AS link, p.path || '#' || t.key AS target FROM candidate c JOIN symbol t ON t.id = c.symbol JOIN file p ON p.id = t.id >> 24
  UNION ALL SELECT u.link, y.ecosystem || ':' || y.unit || ':' || coalesce(y.symbol, '') FROM library_use u JOIN library y ON y.id = u.library`;

/** Every link by its place, with its targets or why it has none. */
function links(path: string): Map<string, Link> {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const members = new Map<unknown, string[]>();
    for (const { link, target } of db.prepare(MEMBERS).iterate())
      members.set(link, [...(members.get(link) ?? []), String(target)]);
    const found = new Map<string, Link>();
    for (const row of db.prepare(LINKS).iterate()) {
      const name = String(row.name);
      const form =
        row.kind !== "calls"
          ? ""
          : name === "(expression)"
            ? " of an expression"
            : name.includes(".")
              ? " of a member"
              : " of a name";
      const place = `${String(row.path)}:${String(row.start)}-${String(row.stop)} ${String(row.kind)} ${name} from ${String(row.source)}`;
      // Two links can share a place: told apart by their order.
      let at = place;
      for (let more = 2; found.has(at); more++) at = `${place} (${more})`;
      const targets = new Set(members.get(row.id));
      if (row.target !== null) targets.add(String(row.target));
      const data = `${String(row.data)}${String(row.more)}`;
      found.set(at, {
        kind: `${String(row.kind)}${form}`,
        at,
        targets: [...targets].sort().join(" | "),
        reason: /"reason":"([^"]+)"/.exec(data)?.[1] ?? "",
      });
    }
    return found;
  } finally {
    db.close();
  }
}

const work = mkdtempSync(join(tmpdir(), "pym-compilers-"));
try {
  const index = (name: string, compiler: string) => {
    const store = join(work, `${name}.sqlite`);
    const { status } = spawnSync(
      process.execPath,
      [
        join(import.meta.dirname, "cold-once.ts"),
        resolve(values.dist),
        resolve(root),
        store,
        "compilers",
      ],
      {
        stdio: ["ignore", "ignore", "inherit"],
        env: { ...process.env, PYMTHEG_TYPESCRIPT: compiler },
      },
    );
    if (status !== 0) throw Error(`The index with ${name} failed`);
    return links(store);
  };
  const before = other ? links(root) : index("5.9", "");
  const after = other ? links(other) : index("7.1", "7.1");
  const columns = [
    "same target",
    "other target",
    "target lost",
    "target new",
    "none, same reason",
    "none, other reason",
    "only 5.9",
    "only 7.1",
  ] as const;
  type Column = (typeof columns)[number];
  const table = new Map<string, Record<Column, number>>();
  const shown = new Map<string, string[]>();
  const put = (kind: string, column: Column, example: string) => {
    const row =
      table.get(kind) ??
      (Object.fromEntries(columns.map((name) => [name, 0])) as Record<
        Column,
        number
      >);
    row[column]++;
    table.set(kind, row);
    const examples = shown.get(column) ?? [];
    shown.set(column, examples);
    if (examples.length < Number(values.show)) examples.push(example);
  };
  let wrong = 0;
  for (const [at, was] of before) {
    const now = after.get(at);
    const column: Column = !now
      ? "only 5.9"
      : was.targets
        ? now.targets === was.targets
          ? "same target"
          : now.targets
            ? "other target"
            : "target lost"
        : now.targets
          ? "target new"
          : now.reason === was.reason
            ? "none, same reason"
            : "none, other reason";
    if (column === "other target" || (!now && was.kind !== "implements"))
      wrong++;
    put(
      was.kind,
      column,
      `${at}\n    5.9: ${was.targets || was.reason}\n    7.1: ${now ? now.targets || now.reason : "no link"}`,
    );
  }
  for (const [at, now] of after)
    if (!before.has(at)) {
      wrong++;
      put(now.kind, "only 7.1", `${at}\n    ${now.targets || now.reason}`);
    }
  console.table(Object.fromEntries(table));
  for (const column of columns)
    if (!/same/.test(column) && shown.get(column)?.length)
      console.log(`\n${column}:\n  ${shown.get(column)!.join("\n  ")}`);
  console.log(`\n${before.size} links; ${wrong} that must not differ`);
  process.exitCode = wrong ? 1 : 0;
} finally {
  rmSync(work, { recursive: true, force: true });
}
