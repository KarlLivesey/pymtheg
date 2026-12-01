// Scratch export of the unchanged production session; no product edits.
import ts from "typescript";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const [input, dist, cohort, out, config] = process.argv.slice(2),
  load = (p) => import(pathToFileURL(join(dist, p)));
const probe = join(dist, "graph/languages/typescript/index-c100.js");
writeFileSync(
  probe,
  readFileSync(join(dist, "graph/languages/typescript/index.js"), "utf8") +
    "\nexport {openSession};\n",
);
const { openSession } = await import(pathToFileURL(probe));
const { projectModel, fromVirtual } = await load(
  "graph/languages/typescript/project.js",
);
const { DependencyInputs } = await load("graph/dependency-inputs.js");
const db = new DatabaseSync(
  join(input, "checkout/.pymtheg/rebuildable/graph.sqlite"),
  { readOnly: true },
);
const files = db
  .prepare("SELECT path,body,status FROM graph_files ORDER BY path")
  .all()
  .map((r) => {
    const f = JSON.parse(r.body);
    return { path: r.path, text: f.text, hash: f.hash, status: r.status };
  });
const contexts = db
  .prepare("SELECT body FROM graph_contexts ORDER BY path")
  .all()
  .map((r) => JSON.parse(r.body));
const metadata = new Map(
  db
    .prepare(
      "SELECT path,json_extract(body,'$.result.data.project') config FROM graph_files",
    )
    .all()
    .map((r) => [r.path, r.config]),
);
const sites = JSON.parse(readFileSync(cohort)).filter(
  (r) => metadata.get(r.file) === config,
);
const model = projectModel(
  files,
  contexts,
  new DependencyInputs(join(input, "checkout"), "typescript"),
);
const group = model.groups.find((g) => g.config === config);
if (!group) throw Error("missing group");
// Preserve every stored failure in this diagnostic, including syntax-phase failures.
for (const f of files)
  if (f.status === "failed")
    model.parseFailures.set(f.path, "Stored failed file");
writeFileSync(
  out + ".progress",
  JSON.stringify({
    phase: "model",
    config,
    roots: group.roots.length,
    sites: sites.length,
    checkJs: group.options.checkJs ?? false,
    allowJs: group.options.allowJs ?? false,
    noImplicitThis:
      group.options.noImplicitThis ?? group.options.strict ?? false,
    workspace: model.hasWorkspacePackages,
  }),
);
const session = openSession(
  () => group.roots.filter((r) => !model.parseFailures.has(r.slice(1))),
  group.options,
  () => model.host(group),
  model.parseFailures,
  new Set(files.map((f) => f.path)),
  group.references,
  model.hasWorkspacePackages,
  (program, fail) => {
    let changed = false;
    for (const s of program.getSourceFiles()) {
      const p = fromVirtual(s.fileName);
      if (p === undefined || !model.owner.has(p)) continue;
      const extra = program.getSyntacticDiagnostics(s);
      if (extra.length && model.failSyntax(p, extra)) changed = true;
    }
    return changed;
  },
  {},
  () => 0,
);
appendFileSync(
  out + ".progress",
  "\n" +
    JSON.stringify({
      phase: "session",
      loaded: session.program.getSourceFiles().length,
      failures: session.failures.size,
    }),
);
const checker = session.checker,
  rows = [],
  maps = new Map();
const path = (s) => fromVirtual(s.fileName) ?? "(compiler-library)";
const decls = (s) =>
  (s?.declarations ?? []).map((d) => ({
    file: path(d.getSourceFile()),
    start: d.getStart(),
    end: d.end,
    kind: ts.SyntaxKind[d.kind],
    name: d.name?.getText(),
    body: !!d.body,
  }));
const typeStrings = new Map(),
  typeName = (t) => {
    if (!typeStrings.has(t)) typeStrings.set(t, checker.typeToString(t));
    return typeStrings.get(t);
  };
for (const site of sites) {
  let map = maps.get(site.file);
  if (!map) {
    map = new Map();
    const sf = session.program.getSourceFile("/" + site.file);
    if (!sf) continue;
    function visit(n) {
      if (ts.isCallExpression(n)) {
        let e = n.expression;
        while (
          ts.isParenthesizedExpression(e) ||
          ts.isAsExpression(e) ||
          ts.isNonNullExpression(e)
        )
          e = e.expression;
        if (
          ts.isPropertyAccessExpression(e) ||
          ts.isElementAccessExpression(e)
        ) {
          const at = ts.isPropertyAccessExpression(e) ? e.name : e;
          map.set(`${at.getStart(sf)}:${at.end}`, e);
        }
      }
      ts.forEachChild(n, visit);
    }
    visit(sf);
    maps.set(site.file, map);
  }
  const e = map.get(`${site.range.start}:${site.range.end}`);
  if (!e) continue;
  const key = ts.isPropertyAccessExpression(e) ? e.name : e.argumentExpression;
  const symbol = checker.getSymbolAtLocation(key),
    type = checker.getTypeAtLocation(e.expression),
    property =
      site.member !== "(computed)"
        ? checker.getPropertyOfType(type, site.member)
        : undefined;
  let fn = e.parent;
  while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
  let cls = e.parent;
  while (cls && !ts.isClassLike(cls)) cls = cls.parent;
  const sig = fn && checker.getSignatureFromDeclaration(fn),
    thisParam = sig?.thisParameter;
  rows.push({
    ...site,
    storedAssumes: site.data?.assumes,
    receiverType: typeName(type),
    typeFlags: type.flags,
    symbol: decls(symbol),
    property: decls(property),
    thisParameter: thisParam
      ? {
          name: thisParam.name,
          type: typeName(checker.getTypeOfSymbolAtLocation(thisParam, e)),
        }
      : undefined,
    enclosingFunction: fn ? ts.SyntaxKind[fn.kind] : undefined,
    enclosingClass: cls?.name?.text,
    heritage: cls?.heritageClauses?.map((h) => h.getText()),
  });
}
const counts = {};
for (const r of rows) {
  const k = JSON.stringify([
    r.category,
    r.direct,
    r.symbol.length > 0,
    r.property.length > 0,
    r.receiverType,
  ]);
  counts[k] = (counts[k] ?? 0) + 1;
}
const requested = new Set([
  ...group.roots.map((r) => r.slice(1)),
  ...model.requested(session.host),
]);
const summary = {
  config,
  sites: sites.length,
  queried: rows.length,
  checkJs: group.options.checkJs ?? false,
  allowJs: group.options.allowJs ?? false,
  noImplicitThis: group.options.noImplicitThis ?? group.options.strict ?? false,
  roots: group.roots.length,
  loaded: session.program.getSourceFiles().length,
  storedFailureInventory: [...session.failures.keys()],
  requestedFailedFiles: [...session.failures.keys()].filter((p) =>
    requested.has(p),
  ),
  runtimeBaseDeclarations: decls(
    checker.resolveName(
      "SQLParserBase",
      session.program.getSourceFile(
        "/test/form/samples/object-tree-shaking-issue-5734/module.js",
      ),
      ts.SymbolFlags.Value,
      false,
    ),
  ),
  counts: Object.entries(counts).map(([k, count]) => ({
    shape: JSON.parse(k),
    count,
  })),
};
writeFileSync(out + ".json", JSON.stringify(summary, null, 2));
writeFileSync(out + ".rows.json", JSON.stringify(rows));
console.log(JSON.stringify(summary));
db.close();
