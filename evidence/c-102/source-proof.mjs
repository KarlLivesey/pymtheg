// Diagnostic source facade only: it neither creates dist nor rewrites retained inputs.
import ts from "typescript";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const [input, dist, scratch] = process.argv.slice(2),
  load = (p) => import(pathToFileURL(join(dist, p)));
const { projectModel, fromVirtual } = await load(
    "graph/languages/typescript/project.js",
  ),
  { DependencyInputs } = await load("graph/dependency-inputs.js");
const db = new DatabaseSync(
  join(input, "checkout/.pymtheg/rebuildable/graph.sqlite"),
  { readOnly: true },
);
const files = db
    .prepare("SELECT body FROM graph_files")
    .all()
    .map((r) => {
      const f = JSON.parse(r.body);
      return { path: f.path, text: f.text, hash: f.hash };
    }),
  byFile = new Map(files.map((f) => [f.path, f]));
const contexts = db
  .prepare("SELECT body FROM graph_contexts")
  .all()
  .map((r) => JSON.parse(r.body));
const model = projectModel(
    files,
    contexts,
    new DependencyInputs(join(input, "checkout"), "typescript"),
  ),
  group = model.groups.find((g) => g.config === "drizzle-orm/tsconfig.json");
const roots = files
    .filter((f) => f.path.startsWith("drizzle-orm/src/"))
    .map((f) => "/" + f.path),
  host = model.host(group);
const program = ts.createProgram({
    rootNames: roots,
    options: group.options,
    host,
  }),
  checker = program.getTypeChecker();
const map = JSON.parse(readFileSync(join(scratch, "exports.map.json"))),
  rows = JSON.parse(
    readFileSync(join(scratch, "census-final.rows.json")),
  ).filter((r) => r.category === "absent-drizzle-dist");
const shapeMap = new Map();
for (const r of rows) {
  const k = JSON.stringify(r.origin);
  const a = shapeMap.get(k) ?? { origin: r.origin, count: 0 };
  a.count++;
  shapeMap.set(k, a);
}
const unalias = (s) =>
  s && s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s;
const declarations = (s) =>
  (s?.declarations ?? []).map((d) => ({
    file: fromVirtual(d.getSourceFile().fileName),
    start: d.getStart(),
    end: d.end,
    kind: ts.SyntaxKind[d.kind],
    name: d.name?.getText(),
    body:
      ((ts.isFunctionDeclaration(d) ||
        ts.isMethodDeclaration(d) ||
        ts.isConstructorDeclaration(d)) &&
        !!d.body) ||
      (ts.isVariableDeclaration(d) &&
        !!d.initializer &&
        (ts.isArrowFunction(d.initializer) ||
          ts.isFunctionExpression(d.initializer))),
    internal: (() => {
      for (let p = d; p && !ts.isSourceFile(p); p = p.parent)
        if (ts.getJSDocTags(p).some((t) => t.tagName.text === "internal"))
          return true;
      return false;
    })(),
  }));
const results = [];
for (const item of shapeMap.values()) {
  const o = item.origin,
    key =
      o.specifier === "drizzle-orm"
        ? "."
        : "./" + o.specifier.slice("drizzle-orm/".length),
    entries = map[key] ?? [];
  if (entries.length !== 1) {
    results.push({
      ...item,
      key,
      outcome: entries.length ? "collision" : "unmapped",
    });
    continue;
  }
  const entry = entries[0],
    sf = program.getSourceFile("/" + entry.source),
    module = sf && checker.getSymbolAtLocation(sf);
  let sym =
    module &&
    (o.imported === "*"
      ? module
      : checker.getExportsOfModule(module).find((s) => s.name === o.imported));
  sym = unalias(sym);
  if (!sym) {
    results.push({
      ...item,
      key,
      source: entry.source,
      outcome: "missing-source-export",
    });
    continue;
  }
  let symbols = [sym],
    types = [
      checker.getTypeOfSymbolAtLocation(
        sym,
        sym.valueDeclaration ?? sym.declarations?.[0] ?? sf,
      ),
    ],
    reason;
  for (const step of o.through) {
    if (
      step === "const-initializer" ||
      step === "dynamic-import" ||
      step === "destructuring" ||
      step === "recorded-require"
    )
      continue;
    types = types.flatMap((t) => (t.isUnion() ? t.types : [t]));
    if (
      types.some((t) => t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown))
    ) {
      reason = "opaque-type";
      break;
    }
    if (step === "call") {
      const all = types.map((t) =>
        checker.getSignaturesOfType(t, ts.SignatureKind.Call),
      );
      if (all.some((s) => !s.length)) {
        reason = "non-callable-chain";
        break;
      }
      types = all.flat().map((s) => checker.getReturnTypeOfSignature(s));
      symbols = [];
    } else if (step.startsWith("member:")) {
      const name = step.slice(7);
      if (name === "(computed)") {
        reason = "computed";
        break;
      }
      const all = types.map((t) => checker.getPropertyOfType(t, name));
      if (all.some((s) => !s)) {
        reason = "missing-chain-member";
        break;
      }
      symbols = [...new Set(all.map(unalias))];
      types = symbols.map((s) =>
        checker.getTypeOfSymbolAtLocation(
          s,
          s.valueDeclaration ?? s.declarations?.[0] ?? sf,
        ),
      );
    }
  }
  const ds = symbols.flatMap(declarations),
    unique = [
      ...new Map(
        ds.map((d) => [JSON.stringify([d.file, d.start, d.end]), d]),
      ).values(),
    ],
    bodies = unique.filter((d) => d.body);
  const outcome =
    reason ??
    (bodies.length === 1
      ? "one-source-body"
      : bodies.length > 1
        ? "multiple-source-bodies"
        : unique.length
          ? "declaration-only"
          : "no-declaration");
  results.push({
    ...item,
    key,
    source: entry.source,
    entryHasInternalText: /@internal\b/.test(
      byFile.get(entry.source)?.text ?? "",
    ),
    outcome,
    declarations: unique,
  });
}
const counts = {};
for (const r of results) counts[r.outcome] = (counts[r.outcome] ?? 0) + r.count;
const internalTargets = results
    .filter(
      (r) =>
        r.outcome === "one-source-body" &&
        r.declarations.some((d) => d.body && d.internal),
    )
    .reduce((n, r) => n + r.count, 0),
  safeEntries = results
    .filter(
      (r) =>
        r.outcome === "one-source-body" &&
        !r.entryHasInternalText &&
        !r.declarations.some((d) => d.internal),
    )
    .reduce((n, r) => n + r.count, 0);
const summary = {
  diagnostic: true,
  facade: "captured-source export map; no generated files",
  sourceCompilerConfig: group.config,
  stripInternal: group.options.stripInternal ?? false,
  roots: roots.length,
  loaded: program.getSourceFiles().length,
  calls: rows.length,
  counts,
  internalBodyOffers: internalTargets,
  oneBodyWithUnmarkedEntryAndDeclaration: safeEntries,
  actualProductionTargetGains: 0,
};
writeFileSync(
  join(scratch, "source-proof.json"),
  JSON.stringify(summary, null, 2),
);
writeFileSync(join(scratch, "source-proof.rows.json"), JSON.stringify(results));
console.log(JSON.stringify(summary));
db.close();
