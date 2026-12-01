// SPDX-License-Identifier: MIT
// C-99: why a TypeScript-owned file's `import * as Schema from "effect/Schema"`
// gains a second declaration when the linked-provider route is on. Rebuilds
// the owning project's program from the stored graph inputs and the
// installed checkout, with the route on and forced off, and reports the
// checker's declarations, the loaded files, and the import chain that loads
// HttpApiSchema.ts. Read-only: the checkout is only read.
// Usage: node schema-trace.mjs DIST TYPESCRIPT CHECKOUT GRAPH FILE[,FILE...]
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

const [dist, compiler, checkout, graph, fileList] = process.argv.slice(2);
const ts = (await import(pathToFileURL(compiler))).default;
const { projectModel, fromVirtual, toVirtual } = await import(pathToFileURL(join(dist, "graph/languages/typescript/project.js")));
const { DependencyInputs } = await import(pathToFileURL(join(dist, "graph/dependency-inputs.js")));
const targets = fileList.split(",");

const db = new DatabaseSync(graph, { readOnly: true });
const files = db.prepare("SELECT path, json_extract(body,'$.text') AS text, json_extract(body,'$.hash') AS hash FROM graph_files").all()
  .filter((f) => typeof f.text === "string" && /\.(?:[cm]?[jt]sx?)$/.test(f.path))
  .map((f) => ({ path: f.path, text: f.text, hash: f.hash, module: "typescript", version: "", result: { status: "clean", symbols: [], links: [], diagnostics: [] } }));
const contexts = db.prepare("SELECT body FROM graph_contexts").all().map(({ body }) => JSON.parse(body)).filter((c) => c.dependency === undefined);
db.close();

function build(routeOn) {
  const inputs = new DependencyInputs(checkout, "typescript");
  const linked = [];
  if (!routeOn) inputs.installedProvider = () => ({ state: "unverified", reason: "route-off" });
  else {
    const original = inputs.installedProvider.bind(inputs);
    inputs.installedProvider = (directory, name) => {
      const result = original(directory, name);
      linked.push({ directory, name, result });
      return result;
    };
  }
  const model = projectModel(files, contexts, inputs);
  const group = model.owner.get(targets[0]);
  const host = model.host(group);
  const program = ts.createProgram({ rootNames: group.roots, options: group.options, host, ...(group.references?.length ? { projectReferences: group.references } : {}) });
  const checker = program.getTypeChecker();
  return { model, group, program, checker, linked, inputs };
}

function declarationsAt(run, path) {
  const source = run.program.getSourceFile(toVirtual(path));
  if (!source) return { missing: true };
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || statement.moduleSpecifier.text !== "effect/Schema") continue;
    const binding = statement.importClause?.namedBindings;
    if (!binding || !ts.isNamespaceImport(binding)) continue;
    const symbol = run.checker.getSymbolAtLocation(binding.name);
    const aliased = symbol && run.checker.getAliasedSymbol(symbol);
    const resolved = run.program.getResolvedModuleFromModuleSpecifier?.(statement.moduleSpecifier, source)?.resolvedModule?.resolvedFileName;
    return {
      resolvedModule: resolved && (fromVirtual(resolved) ?? resolved),
      aliasedSymbol: aliased?.name,
      declarations: (aliased?.declarations ?? []).map((d) => ({
        file: fromVirtual(d.getSourceFile().fileName) ?? d.getSourceFile().fileName,
        kind: ts.SyntaxKind[d.kind],
        text: d.getText().slice(0, 40).replace(/\s+/g, " "),
      })),
    };
  }
  return { noNamespaceImport: true };
}

/** Shortest import chain from the program's roots to `goal`, marking edges by route. */
function chain(run, goal) {
  const files = run.program.getSourceFiles();
  const edges = new Map();
  for (const source of files) {
    const from = fromVirtual(source.fileName) ?? source.fileName;
    const out = [];
    const visit = (node) => {
      const literal =
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier) ? node.moduleSpecifier
        : ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteralLike(node.argument.literal) ? node.argument.literal
        : ts.isModuleDeclaration(node) && ts.isStringLiteralLike(node.name) ? node.name : undefined;
      if (literal) {
        const resolved = run.program.getResolvedModuleFromModuleSpecifier?.(literal, source)?.resolvedModule?.resolvedFileName;
        if (resolved) {
          const to = fromVirtual(resolved) ?? resolved;
          const selected = run.model.selectSpecifier(literal.text, from, literal);
          out.push({ to, specifier: literal.text, linked: run.model.denoSelfExport(literal, from) !== undefined && selected !== literal.text });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    edges.set(from, out);
  }
  const roots = run.group.roots.map((r) => fromVirtual(r) ?? r);
  const previous = new Map(roots.map((r) => [r, null]));
  const queue = [...roots];
  while (queue.length) {
    const at = queue.shift();
    if (at === goal) break;
    for (const edge of edges.get(at) ?? [])
      if (!previous.has(edge.to)) { previous.set(edge.to, { from: at, ...edge }); queue.push(edge.to); }
  }
  if (!previous.has(goal)) return null;
  const path = [];
  for (let at = goal; previous.get(at); at = previous.get(at).from) path.unshift(previous.get(at));
  return path.map(({ from, to, specifier, linked }) => ({ from, specifier, to, linked }));
}

/** Declarations of the identifier at a position (globals audit). */
function globalAt(run, path, start) {
  const source = run.program.getSourceFile(toVirtual(path));
  if (!source) return { missing: true };
  let found;
  const visit = (node) => { if (node.getStart(source) === start && ts.isIdentifier(node)) found = node; else if (node.pos <= start && node.end > start) ts.forEachChild(node, visit); };
  visit(source);
  if (!found) return { noIdentifier: true };
  const symbol = run.checker.getSymbolAtLocation(found);
  return { name: found.text, declarations: (symbol?.declarations ?? []).map((d) => fromVirtual(d.getSourceFile().fileName) ?? d.getSourceFile().fileName.replace(/^.*\/node_modules\//, "node_modules/")) };
}

const on = build(true);
const off = build(false);
const loaded = (run) => new Set(run.program.getSourceFiles().map((s) => fromVirtual(s.fileName) ?? s.fileName));
const [onFiles, offFiles] = [loaded(on), loaded(off)];
const goal = process.env.GOAL ?? "packages/effect/src/http-api/HttpApiSchema.ts";
const globals = (process.env.GLOBALS ?? "").split(",").filter(Boolean).map((item) => { const [path, start] = item.split(":"); return { path, start: Number(start) }; });
console.log(JSON.stringify({
  project: on.group.config,
  owners: Object.fromEntries(targets.map((t) => [t, on.model.owner.get(t)?.config ?? null])),
  loadedFiles: { on: onFiles.size, off: offFiles.size },
  onlyWithRoute: [...onFiles].filter((f) => !offFiles.has(f)).slice(0, 40),
  onlyWithoutRoute: [...offFiles].filter((f) => !onFiles.has(f)).slice(0, 20),
  httpApiSchemaLoaded: { on: onFiles.has(goal), off: offFiles.has(goal) },
  chainWithRoute: chain(on, goal),
  chainWithoutRoute: chain(off, goal),
  declarations: Object.fromEntries(targets.map((t) => [t, { on: declarationsAt(on, t), off: declarationsAt(off, t) }])),
  globals: globals.map(({ path, start }) => ({ path, start, on: globalAt(on, path, start), off: globalAt(off, path, start) })),
  linkedLookups: on.linked.length,
  linkedLookupsPresent: on.linked.filter((l) => l.result.state === "present").map((l) => `${l.directory} ${l.name} -> ${l.result.path}`).filter((v, i, a) => a.indexOf(v) === i).slice(0, 20),
}, null, 1));
