// Read-only census and bounded file-local diagnostic reproduction.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
const [graph, release, output, mode] = process.argv.slice(2);
const require = createRequire(release + "/package.json");
const ts = require("typescript");
const { syntaxFailure } = await import(
  pathToFileURL(release + "/dist/graph/languages/typescript/project.js")
);
const db = new DatabaseSync(graph, { readOnly: true });
const rows = db
  .prepare("SELECT body FROM graph_files ORDER BY path")
  .all()
  .map((r) => JSON.parse(r.body));
const contexts = db
  .prepare("SELECT body FROM graph_contexts ORDER BY path")
  .all()
  .map((r) => JSON.parse(r.body));
const failures = rows.filter((f) => f.result.status === "failed");
const typescript = rows.filter((f) => f.module === "typescript");
const count = (xs, key) =>
  Object.fromEntries(
    [...Map.groupBy(xs, key)]
      .map(([k, v]) => [k, v.length])
      .sort((a, b) => b[1] - a[1]),
  );
const diagnosticSet = (d) =>
  JSON.stringify(d.map((x) => JSON.stringify(x)).sort());
const hash = (value) => createHash("sha256").update(value).digest("hex");
const unclassified = failures.filter((f) => !f.result.failureKind);
const js = unclassified.filter((f) => /\.[cm]?jsx?$/.test(f.path) && f.text);
const extra = (file, options) => {
  const source = ts.createSourceFile(
    "/" + file.path,
    file.text,
    ts.ScriptTarget.Latest,
    true,
  );
  const host = ts.createCompilerHost(options);
  host.getSourceFile = (path) =>
    path === source.fileName ? source : undefined;
  host.fileExists = (path) => path === source.fileName;
  host.readFile = (path) => (path === source.fileName ? file.text : undefined);
  host.writeFile = () => {
    throw Error("No writes");
  };
  const program = ts.createProgram([source.fileName], options, host);
  return program.getSyntacticDiagnostics(source);
};
const records = [];
for (const file of js) {
  const checks = [];
  for (const experimentalDecorators of [false, true]) {
    try {
      const options = {
        allowJs: true,
        noLib: true,
        noResolve: true,
        experimentalDecorators,
      };
      const diagnostics = extra(file, options);
      const local = syntaxFailure(file.path, file.text, diagnostics);
      checks.push({
        experimentalDecorators,
        equal:
          diagnosticSet(local?.diagnostics ?? []) ===
          diagnosticSet(file.result.diagnostics),
        diagnostics: local?.diagnostics ?? [],
        codes: diagnostics.map((d) => d.code),
      });
    } catch (error) {
      checks.push({ experimentalDecorators, error: String(error) });
    }
  }
  records.push({ path: file.path, stored: file.result.diagnostics, checks });
  if (records.length % 1000 === 0)
    console.error(JSON.stringify({ completed: records.length }));
}
const nonReproduced = records.filter((r) => r.checks.some((c) => !c.equal));
const graphHash = createHash("sha256");
for await (const bytes of createReadStream(graph)) graphHash.update(bytes);
const summary = {
  mode,
  compiler: ts.version,
  files: rows.length,
  links: db.prepare("SELECT count(*) n FROM graph_links").get().n,
  failures: failures.length,
  kinds: count(failures, (f) => f.result.failureKind ?? "unclassified"),
  moduleKinds: count(
    failures,
    (f) => f.module + ":" + (f.result.failureKind ?? "unclassified"),
  ),
  cacheMarkers: db.prepare("SELECT count(*) n FROM graph_parse_failures").get()
    .n,
  failurePrefixes: count(
    failures,
    (f) =>
      f.result.diagnostics[0]?.message
        .replace(/Syntax error at line \d+, column \d+: /, "Syntax error: ")
        .replace(/ Found:.*$/, "") ?? "(none)",
  ),
  contexts: {
    count: contexts.length,
    inventorySha256: hash(
      JSON.stringify(contexts.map((c) => [c.path, c.hash])),
    ),
    configPaths: contexts
      .filter((c) => /(?:^|\/)(?:tsconfig|jsconfig).*\.json$/.test(c.path))
      .map((c) => c.path),
  },
  unclassifiedExtensions: count(
    unclassified,
    (f) => f.path.match(/\.[^.\/]+$/)?.[0] ?? "(none)",
  ),
  unclassifiedNonJS: unclassified
    .filter((f) => !js.includes(f))
    .map((f) => ({
      path: f.path,
      textLength: f.text.length,
      result: f.result,
    })),
  transient: failures
    .filter((f) => f.result.failureKind === "transient")
    .map((f) => ({ path: f.path, diagnostics: f.result.diagnostics })),
  js: {
    selected: js.length,
    bothEqual: records.filter((r) => r.checks.every((c) => c.equal)).length,
    falseEqual: records.filter((r) => r.checks[0].equal).length,
    trueEqual: records.filter((r) => r.checks[1].equal).length,
    exceptions: records.filter((r) => r.checks.some((c) => c.error)),
    nonReproduced,
  },
  inputHashes: {
    graph: graphHash.digest("hex"),
    compiler: hash(readFileSync(require.resolve("typescript"))),
  },
};
writeFileSync(output, JSON.stringify(summary, null, 2) + "\n");
console.log(
  JSON.stringify({
    mode,
    files: summary.files,
    failures: summary.failures,
    kinds: summary.kinds,
    js: {
      selected: js.length,
      bothEqual: summary.js.bothEqual,
      falseEqual: summary.js.falseEqual,
      trueEqual: summary.js.trueEqual,
    },
    nonReproduced: nonReproduced.length,
  }),
);
