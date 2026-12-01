// Strict same-project target and unrelated-row audit; version fields are explicit.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  symlinkSync,
  existsSync,
  readdirSync,
} from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { exportRefresh } from "../../scripts/sweep/coverage-refresh-export.mjs";
const [out, mode, root, originalRoot] = process.argv.slice(2),
  db = new DatabaseSync(join(out, "reference.sqlite"), { readOnly: true });
for (const [alias, file] of [
  ["c", "cold.sqlite"],
  ["w", "warm.sqlite"],
])
  db.prepare(`ATTACH DATABASE ? AS ${alias}`).run(join(out, file));
const tables = [
  "graph_files",
  "graph_contexts",
  "graph_symbols",
  "graph_links",
  "graph_candidates",
  "graph_library_targets",
  "graph_parse_failures",
];
const delta = (a, b, t) =>
  db
    .prepare(
      `SELECT count(*) n FROM (SELECT * FROM ${a}.${t} EXCEPT SELECT * FROM ${b}.${t})`,
    )
    .get().n;
const coldWarm = {};
for (const t of tables) {
  coldWarm[t] = delta("c", "w", t) + delta("w", "c", t);
  assert.equal(coldWarm[t], 0, "warm rows " + t);
}
for (const key of ["project", "schema"])
  assert.equal(
    db.prepare("SELECT value FROM c.graph_meta WHERE key=?").get(key).value,
    db.prepare("SELECT value FROM main.graph_meta WHERE key=?").get(key).value,
  );
const stableTables = {};
for (const t of ["graph_symbols", "graph_candidates", "graph_parse_failures"]) {
  stableTables[t] = delta("main", "c", t) + delta("c", "main", t);
  if (t !== "graph_parse_failures") assert.equal(stableTables[t], 0, t);
}
let copiedDependencyStampChanges = 0,
  copiedDirectoryAllocationChanges = 0,
  directoryEntryListsCompared = 0;
const oldContexts = db
    .prepare("SELECT path,body FROM graph_contexts ORDER BY path")
    .all(),
  newContexts = db
    .prepare("SELECT path,body FROM c.graph_contexts ORDER BY path")
    .all();
assert.equal(newContexts.length, oldContexts.length);
for (let i = 0; i < oldContexts.length; i++) {
  const b = JSON.parse(oldContexts[i].body),
    c = JSON.parse(newContexts[i].body);
  assert.equal(c.path, b.path);
  const bs = b.dependency?.stamp,
    cs = c.dependency?.stamp;
  if (bs !== cs) {
    assert.equal(typeof bs, "string");
    assert.equal(typeof cs, "string");
    const a = bs.split("\0"),
      z = cs.split("\0");
    assert.equal(a.length, 7);
    assert.equal(z.length, 7);
    for (const k of [0, 3, 5])
      assert.equal(z[k], a[k], "dependency path/mode/mtime identity " + b.path);
    if ((Number(a[3]) & 0o170000) === 0o040000) {
      assert.ok(
        root && originalRoot,
        "directory copy proof requires both roots",
      );
      assert.ok(!a[0].startsWith("/") && !a[0].split("/").includes(".."));
      assert.deepEqual(
        readdirSync(join(root, a[0])).sort(),
        readdirSync(join(originalRoot, a[0])).sort(),
        "directory entries " + b.path,
      );
      directoryEntryListsCompared++;
      if (a[4] !== z[4]) copiedDirectoryAllocationChanges++;
    } else assert.equal(z[4], a[4], "dependency file byte size " + b.path);
    copiedDependencyStampChanges++;
  }
  if (b.dependency) delete b.dependency.stamp;
  if (c.dependency) delete c.dependency.stamp;
  assert.deepEqual(c, b, "context bytes or status " + b.path);
}
const normalizeFailures = (schema) =>
  db
    .prepare(`SELECT * FROM ${schema}.graph_parse_failures ORDER BY path`)
    .all()
    .map(({ version, ...r }) => {
      assert.ok(
        ["58+typescript-5.9.3", "59+typescript-5.9.3"].includes(version),
      );
      return r;
    });
assert.deepEqual(
  normalizeFailures("c"),
  normalizeFailures("main"),
  "failed cache facts",
);
assert.equal(
  db.prepare("SELECT count(*) n FROM graph_files").get().n,
  db.prepare("SELECT count(*) n FROM c.graph_files").get().n,
);
assert.equal(
  db.prepare("SELECT count(*) n FROM graph_links").get().n,
  db.prepare("SELECT count(*) n FROM c.graph_links").get().n,
);
for (const [table, key] of [
  ["graph_links", "id"],
  ["graph_files", "path"],
])
  for (const [a, b] of [
    ["main", "c"],
    ["c", "main"],
  ])
    assert.equal(
      db
        .prepare(
          `SELECT count(*) n FROM (SELECT ${key} FROM ${a}.${table} EXCEPT SELECT ${key} FROM ${b}.${table})`,
        )
        .get().n,
      0,
      "site identity " + table,
    );
const syntaxes = new Map();
function syntax(file, range) {
  let map = syntaxes.get(file);
  if (!map) {
    const text = JSON.parse(
        db.prepare("SELECT body FROM graph_files WHERE path=?").get(file).body,
      ).text,
      sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    map = new Map();
    function visit(n) {
      if (
        ts.isCallExpression(n) &&
        !ts.isOptionalChain(n) &&
        ts.isParenthesizedExpression(n.expression)
      ) {
        let e = n.expression;
        while (ts.isParenthesizedExpression(e)) e = e.expression;
        if (
          ts.isBinaryExpression(e) &&
          e.operatorToken.kind === ts.SyntaxKind.CommaToken &&
          ts.isNumericLiteral(e.left) &&
          e.left.getText(sf) === "0" &&
          ts.isPropertyAccessExpression(e.right) &&
          !ts.isOptionalChain(e.right)
        )
          map.set(
            `${n.expression.getStart(sf)}:${n.expression.end}`,
            e.right.getText(sf),
          );
      }
      ts.forEachChild(n, visit);
    }
    visit(sf);
    syntaxes.set(file, map);
  }
  return map.get(`${range.start}:${range.end}`);
}
let fileVersionChanges = 0,
  parsedLinkChanges = 0;
for (const row of db
  .prepare(
    "SELECT b.path,b.body old,c.body next FROM graph_files b JOIN c.graph_files c USING(path)",
  )
  .iterate()) {
  const b = JSON.parse(row.old),
    c = JSON.parse(row.next);
  assert.equal(b.version, "58+typescript-5.9.3");
  assert.equal(c.version, "59+typescript-5.9.3");
  fileVersionChanges++;
  delete b.version;
  delete c.version;
  for (const f of [b, c])
    if (f.result?.data?.analyzer) {
      assert.ok(
        ["58+typescript-5.9.3", "59+typescript-5.9.3"].includes(
          f.result.data.analyzer,
        ),
      );
      delete f.result.data.analyzer;
    }
  const bl = b.result.links,
    cl = c.result.links;
  assert.equal(bl.length, cl.length, row.path);
  delete b.result.links;
  delete c.result.links;
  assert.deepEqual(c, b, "unrelated file facts " + row.path);
  for (let i = 0; i < bl.length; i++) {
    if (JSON.stringify(bl[i]) === JSON.stringify(cl[i])) continue;
    assert.ok(
      syntax(row.path, bl[i].range),
      "unrelated parsed site " + row.path,
    );
    assert.equal(cl[i].targetName, bl[i].targetName);
    assert.deepEqual(cl[i].range, bl[i].range);
    parsedLinkChanges++;
  }
}
const changed = db
  .prepare(
    "SELECT b.id,b.file,b.body old,c.body next,b.resolution before,c.resolution after FROM graph_links b JOIN c.graph_links c USING(id) WHERE b.body<>c.body OR b.resolution<>c.resolution OR b.source IS NOT c.source OR b.target IS NOT c.target OR b.file<>c.file OR b.kind<>c.kind OR b.module<>c.module OR b.origin<>c.origin",
  )
  .all();
const groups = {},
  ids = new Set();
let gains = 0;
for (const row of changed) {
  const b = JSON.parse(row.old),
    c = JSON.parse(row.next),
    member = syntax(row.file, b.range);
  assert.ok(member, "unrelated changed published site " + row.file);
  assert.equal(row.before, "unresolved");
  assert.equal(b.kind, "calls");
  assert.equal(b.targetName, "(expression)");
  assert.equal(c.targetName, b.targetName);
  assert.deepEqual(c.range, b.range);
  assert.equal(c.sourceId, b.sourceId);
  for (const assumption of b.data?.assumes ?? [])
    assert.ok(c.data?.assumes?.includes(assumption), "old assumption lost");
  ids.add(row.id);
  const key = JSON.stringify([
    member,
    row.before,
    row.after,
    b.data?.reason,
    c.data?.reason,
  ]);
  groups[key] = (groups[key] ?? 0) + 1;
  if (["resolved", "library"].includes(row.after)) gains++;
}
assert.equal(
  delta("main", "c", "graph_library_targets"),
  0,
  "old library targets lost",
);
const added = db
  .prepare(
    "SELECT * FROM (SELECT * FROM c.graph_library_targets EXCEPT SELECT * FROM main.graph_library_targets)",
  )
  .all();
const libraryGroups = {};
for (const r of added) {
  assert.ok(ids.has(r.link));
  assert.equal(r.role, "target");
  const k = JSON.stringify([r.unit, r.symbol, r.evidence]);
  libraryGroups[k] = (libraryGroups[k] ?? 0) + 1;
}
const failures = (alias) =>
  db
    .prepare(
      `SELECT path FROM ${alias}.graph_files WHERE status='failed' ORDER BY path`,
    )
    .all()
    .map((r) => r.path);
assert.deepEqual(failures("c"), failures("main"));
assert.deepEqual(failures("w"), failures("main"));
const reports = ["cold", "warm"].map((n) =>
  JSON.parse(readFileSync(join(out, n + ".out"))),
);
assert.ok(reports.every((r) => r.counts.failed === failures("main").length));
const exported = [];
for (const [label, schema, file] of [
  ["reference", "main", "reference.sqlite"],
  ["cold", "c", "cold.sqlite"],
  ["warm", "w", "warm.sqlite"],
]) {
  const attempt = join(out, "refresh", label),
    dir = join(attempt, "checkout/.pymtheg/rebuildable");
  mkdirSync(dir, { recursive: true });
  if (!existsSync(join(dir, "graph.sqlite")))
    symlinkSync(join(out, file), join(dir, "graph.sqlite"));
  const counts = {
    files: db.prepare(`SELECT count(*) n FROM ${schema}.graph_files`).get().n,
    symbols: db.prepare(`SELECT count(*) n FROM ${schema}.graph_symbols`).get()
      .n,
    links: db.prepare(`SELECT count(*) n FROM ${schema}.graph_links`).get().n,
    failed: failures(schema).length,
    partial: db
      .prepare(
        `SELECT count(*) n FROM ${schema}.graph_files WHERE status='partial'`,
      )
      .get().n,
  };
  for (const state of ["unresolved", "ambiguous", "library"])
    counts[state] = db
      .prepare(
        `SELECT count(*) n FROM ${schema}.graph_links WHERE resolution=?`,
      )
      .get(state).n;
  writeFileSync(join(attempt, "warm.out"), JSON.stringify({ counts }));
  const target = join(out, "refresh-" + label + ".json");
  exportRefresh(
    {
      mode,
      release: {
        sha256: label === "reference" ? "c82-reference" : "c88-current",
      },
      repos: [
        {
          id: "mui/material-ui",
          language: "typescript",
          commit: "63c1adaf0e2713bf772f07356c568441f310ad46",
          outcome: "finished",
        },
      ],
    },
    target,
    () => attempt,
  );
  const r = JSON.parse(readFileSync(target)).repos[0];
  exported.push({ label, counts: r.counts });
}
const result = {
  mode,
  pin: "63c1adaf0e2713bf772f07356c568441f310ad46",
  base: "0855aa70503c1bc81b28b620d6059f9d83344e92",
  fileVersionChanges,
  copiedDependencyStampChanges,
  copiedDirectoryAllocationChanges,
  directoryEntryListsCompared,
  parsedLinkChanges,
  changedPublishedRows: changed.length,
  definiteGains: gains,
  changes: groups,
  newLibraryTargets: libraryGroups,
  stableTables,
  coldWarm,
  failures: failures("main"),
  scores: exported,
  rawReports: reports.map((r, i) => ({
    phase: ["cold", "warm"][i],
    status: r.status,
    counts: r.counts,
    sync: r.sync.mode,
  })),
};
writeFileSync(join(out, "audit.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result));
db.close();
