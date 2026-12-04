import { DatabaseSync } from "node:sqlite";
import ts from "typescript";
import { join } from "node:path";
import { writeFileSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  storedReasons,
  firstBlocker,
} from "../../scripts/sweep/coverage-refresh-data.mjs";
const [input, out] = process.argv.slice(2),
  db = new DatabaseSync(
    join(input, "checkout/.pymtheg/rebuildable/graph.sqlite"),
    { readOnly: true },
  );
const hash = (x) =>
  createHash("sha256").update(JSON.stringify(x)).digest("hex");
const groups = {},
  files = [],
  sites = [];
let noSymbol = 0,
  exact = 0,
  direct = 0;
function bucket(file) {
  return file.startsWith("src/")
    ? "implementation"
    : file.startsWith("dist/")
      ? "generated-distribution"
      : file.startsWith("test/") || file.startsWith("test-")
        ? "tests-fixtures"
        : "other";
}
const byFile = new Map();
for (const r of db
  .prepare(
    "SELECT id,file,body,resolution FROM graph_links WHERE kind='calls' AND resolution='unresolved'",
  )
  .iterate()) {
  const link = JSON.parse(r.body);
  if (
    firstBlocker(storedReasons(link.data ?? {}), r.resolution) !== "no-symbol"
  )
    continue;
  const rows = byFile.get(r.file) ?? [];
  rows.push({ ...r, link });
  byFile.set(r.file, rows);
}
for (const row of db
  .prepare("SELECT path,body,status FROM graph_files ORDER BY path")
  .iterate()) {
  const links = byFile.get(row.path) ?? [];
  noSymbol += links.length;
  if (!links.length) continue;
  const file = JSON.parse(row.body),
    sf = ts.createSourceFile(row.path, file.text, ts.ScriptTarget.Latest, true),
    byRange = new Map();
  function unwrap(n) {
    while (
      ts.isParenthesizedExpression(n) ||
      ts.isAsExpression(n) ||
      ts.isNonNullExpression(n)
    )
      n = n.expression;
    return n;
  }
  function visit(n) {
    if (ts.isCallExpression(n)) {
      const e = unwrap(n.expression);
      if (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) {
        let root = unwrap(e.expression),
          depth = 1;
        while (
          ts.isPropertyAccessExpression(root) ||
          ts.isElementAccessExpression(root)
        ) {
          root = unwrap(root.expression);
          depth++;
        }
        if (root.kind === ts.SyntaxKind.ThisKeyword) {
          const at = ts.isPropertyAccessExpression(e) ? e.name : e;
          byRange.set(`${at.getStart(sf)}:${at.end}`, {
            accessKind: ts.isPropertyAccessExpression(e)
              ? "property"
              : ts.isStringLiteralLike(e.argumentExpression) ||
                  ts.isNumericLiteral(e.argumentExpression)
                ? "element-literal"
                : "element-dynamic",
            direct: depth === 1,
            depth,
            optional: ts.isOptionalChain(n),
            member: ts.isPropertyAccessExpression(e)
              ? e.name.text
              : ts.isStringLiteralLike(e.argumentExpression)
                ? e.argumentExpression.text
                : "(computed)",
            start: n.getStart(sf),
            end: n.end,
          });
        }
      }
    }
    ts.forEachChild(n, visit);
  }
  visit(sf);
  let count = 0;
  for (const r of links) {
    const l = r.link,
      s = byRange.get(`${l.range.start}:${l.range.end}`);
    if (!s) continue;
    count++;
    exact++;
    if (s.direct) direct++;
    const cat = bucket(row.path),
      key = JSON.stringify([cat, s.direct ? "direct" : "chain", s.member]);
    groups[key] = (groups[key] ?? 0) + 1;
    sites.push({
      file: row.path,
      index: l.id,
      id: r.id,
      range: l.range,
      name: l.targetName,
      ...s,
      category: cat,
      data: l.data,
      sourceId: l.sourceId,
    });
  }
  if (count)
    files.push({
      file: row.path,
      count,
      category: bucket(row.path),
      metadataKeys: Object.keys(file.result.data ?? {}),
      metadata: file.result.data,
    });
}
const result = {
  pin: "c728cb2481bc0ef4cc29f59c5a3df2ca01f8e5c1",
  noSymbolCalls: noSymbol,
  thisRootedCalls: exact,
  directThisCalls: direct,
  groups: Object.entries(groups)
    .sort((a, b) => b[1] - a[1])
    .map(([k, count]) => ({ shape: JSON.parse(k), count })),
  files: files.map(({ metadata, ...r }) => r),
  failed: db
    .prepare("SELECT path FROM graph_files WHERE status=?")
    .all("failed")
    .map((r) => r.path),
  sourceInventorySha256: hash(
    db
      .prepare(
        "SELECT path,json_extract(body,'$.hash') hash FROM graph_files ORDER BY path",
      )
      .all(),
  ),
  contextInventorySha256: hash(
    db.prepare("SELECT * FROM graph_contexts ORDER BY path").all(),
  ),
};
writeFileSync(out + ".json", JSON.stringify(result, null, 2));
writeFileSync(out + ".sites.json", JSON.stringify(sites));
writeFileSync(out + ".metadata.json", JSON.stringify(files));
console.log(
  JSON.stringify({
    ...result,
    files: result.files.slice(0, 8),
    groups: result.groups.slice(0, 15),
  }),
);
db.close();
