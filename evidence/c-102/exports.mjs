import ts from "typescript";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
const [input, out] = process.argv.slice(2),
  db = new DatabaseSync(
    join(input, "checkout/.pymtheg/rebuildable/graph.sqlite"),
    { readOnly: true },
  );
const sources = db
  .prepare(
    "SELECT path,body FROM graph_files WHERE path LIKE 'drizzle-orm/src/%.ts' ORDER BY path",
  )
  .all()
  .map((r) => ({ ...r, text: JSON.parse(r.body).text }));
const map = new Map();
for (const f of sources) {
  const entry = f.path.slice("drizzle-orm/src/".length, -3),
    key = entry === "index" ? "." : "./" + entry.replace(/\/index$/, "");
  const a = map.get(key) ?? [];
  a.push({
    source: f.path,
    entry,
    importTypes: `./${entry}.d.ts`,
    requireTypes: `./${entry}.d.cts`,
    importRuntime: `./${entry}.js`,
    requireRuntime: `./${entry}.cjs`,
  });
  map.set(key, a);
}
const internals = [];
for (const f of sources) {
  const sf = ts.createSourceFile(f.path, f.text, ts.ScriptTarget.Latest, true);
  function visit(n) {
    if (ts.getJSDocTags(n).some((t) => t.tagName.text === "internal"))
      internals.push({
        file: f.path,
        start: n.getStart(sf),
        end: n.end,
        kind: ts.SyntaxKind[n.kind],
        name: n.name?.getText(sf),
      });
    ts.forEachChild(n, visit);
  }
  visit(sf);
}
const result = {
  sourceEntries: sources.length,
  exportKeys: map.size,
  collisions: [...map]
    .filter(([, a]) => a.length > 1)
    .map(([key, entries]) => ({ key, entries })),
  declarationInputFiles: sources
    .filter((f) => f.path.endsWith(".d.ts"))
    .map((f) => f.path),
  internalNodes: internals.length,
  internalFiles: new Set(internals.map((r) => r.file)).size,
  mapSha256: createHash("sha256")
    .update(JSON.stringify([...map]))
    .digest("hex"),
};
writeFileSync(out + ".json", JSON.stringify(result, null, 2));
writeFileSync(out + ".map.json", JSON.stringify(Object.fromEntries(map)));
writeFileSync(out + ".internal.json", JSON.stringify(internals));
console.log(JSON.stringify(result));
db.close();
