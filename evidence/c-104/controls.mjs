// File-local pinned-compiler controls; diagnostics only, no application execution.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
const [graph, release, encodingRoot, out] = process.argv.slice(2);
const require = createRequire(release + "/package.json"),
  ts = require("typescript");
const { syntaxFailure } = await import(
  pathToFileURL(release + "/dist/graph/languages/typescript/project.js")
);
const db = new DatabaseSync(graph, { readOnly: true });
const hash = (x) => createHash("sha256").update(x).digest("hex");
function check(path, text, options = {}) {
  const source = ts.createSourceFile(
    "/" + path,
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  const opts = { allowJs: true, noLib: true, noResolve: true, ...options };
  const host = ts.createCompilerHost(opts);
  host.getSourceFile = (p) => (p === source.fileName ? source : undefined);
  host.readFile = (p) => (p === source.fileName ? text : undefined);
  host.fileExists = (p) => p === source.fileName;
  const program = ts.createProgram([source.fileName], opts, host);
  const diagnostics = program.getSyntacticDiagnostics(source);
  return {
    source,
    program,
    codes: diagnostics.map((d) => d.code),
    failure: syntaxFailure(path, text, diagnostics),
  };
}
const annotation = check("sample.js", "let x: number = 1;");
assert.equal(syntaxFailure("sample.js", "let x: number = 1;"), undefined);
assert.deepEqual(annotation.codes, [8010]);
const bom = check("sample.js", "\uFEFF// line\r\nlet x: number = 1;");
assert.equal(bom.failure.diagnostics[0].range.start, 17);
assert.ok(bom.failure.diagnostics[0].message.includes("line 2, column 8"));
const decorator = {};
for (const experimentalDecorators of [false, true])
  decorator[experimentalDecorators] = check(
    "sample.js",
    "class C { f(@dec x) {} }",
    { experimentalDecorators },
  ).codes;
assert.deepEqual(decorator.false, [1206]);
assert.deepEqual(decorator.true, []);
const stored = JSON.parse(
  db
    .prepare(
      "select body from graph_files where path='tsc/testdata/baselines/reference/compiler/2dArrays.js'",
    )
    .get().body,
);
const reproduced = check(stored.path, stored.text).failure;
assert.deepEqual(reproduced.diagnostics, stored.result.diagnostics);
const semanticContext = check("sample.js", stored.text, {
  experimentalDecorators: false,
  checkJs: true,
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  jsx: ts.JsxEmit.Preserve,
  allowImportingTsExtensions: true,
});
assert.deepEqual(
  semanticContext.failure.diagnostics,
  stored.result.diagnostics,
);
const encodingPaths = [
  "tsc/testdata/tests/cases/compiler/bom-utf16be.ts",
  "tsc/testdata/tests/cases/compiler/bom-utf16le.ts",
  "tsc/testdata/tests/cases/compiler/regexInvalidUtf8WithUnicodeFlag.ts",
  "tsc/testdata/baselines/reference/compiler/regexInvalidUtf8WithUnicodeFlag.js",
];
const encodings = encodingPaths.map((path) => {
  const bytes = readFileSync(encodingRoot + "/" + path),
    old = JSON.parse(
      db.prepare("select body from graph_files where path=?").get(path).body,
    );
  assert.equal(hash(bytes), old.hash);
  assert.equal(old.text, "");
  assert.equal(old.result.status, "failed");
  assert.deepEqual(old.result.symbols, []);
  assert.deepEqual(old.result.links, []);
  assert.deepEqual(old.result, {
    status: "failed",
    diagnostics: [
      { message: "Unsupported source encoding: expected valid UTF-8" },
    ],
    symbols: [],
    links: [],
  });
  let invalid = false;
  try {
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    invalid = true;
  }
  assert.equal(invalid, true);
  return {
    path,
    bytes: bytes.length,
    sha256: hash(bytes),
    fatalUtf8Rejected: invalid,
    storedEmptyText: true,
    storedDiagnostics: old.result.diagnostics,
  };
});
const importRow = JSON.parse(
  db
    .prepare(
      "select body from graph_files where path='tsc/testdata/baselines/reference/conformance/dynamicImportDefer(module=esnext).js'",
    )
    .get()?.body ??
    db
      .prepare(
        "select body from graph_files where path like '%dynamicImportDefer%' and json_extract(body,'$.result.status')='failed' order by path limit 1",
      )
      .get().body,
);
const defer = check(importRow.path, importRow.text),
  checker = defer.program.getTypeChecker();
let compilerError;
function visit(node) {
  try {
    checker.getTypeAtLocation(node);
  } catch (error) {
    compilerError ??= String(error);
  }
  ts.forEachChild(node, visit);
}
visit(defer.source);
assert.equal(defer.failure, undefined);
assert.ok(
  importRow.result.diagnostics[0].message.startsWith(
    "The TypeScript compiler failed",
  ),
);
const minimal = (message) => ({
  status: "failed",
  diagnostics: [{ message }],
  symbols: [],
  links: [],
});
assert.notDeepEqual(
  minimal(stored.result.diagnostics[0].message),
  stored.result,
);
const transient = JSON.parse(
  db
    .prepare(
      "select body from graph_files where json_extract(body,'$.result.failureKind')='transient' order by path limit 1",
    )
    .get().body,
);
assert.notDeepEqual(
  minimal(transient.result.diagnostics[0].message),
  transient.result,
);
writeFileSync(
  out,
  JSON.stringify(
    {
      compiler: ts.version,
      annotation: {
        parserOnlyFailure: false,
        compilerSyntaxCodes: annotation.codes,
        diagnostics: annotation.failure.diagnostics,
      },
      bom: { codes: bom.codes, diagnostics: bom.failure.diagnostics },
      decorator,
      storedFirst: {
        path: stored.path,
        exactOrderedDiagnostics: true,
        inferredContextControl: true,
      },
      encodings,
      defer: {
        path: importRow.path,
        syntaxFailure: false,
        observedCheckerError: compilerError ?? null,
        storedCompilerFailureReproduced:
          !!compilerError &&
          importRow.result.diagnostics[0].message.endsWith(
            compilerError.replace(/^Error: /, ""),
          ),
      },
      minimalResultGuard: {
        storedInvalidRejected: true,
        transientRejected: true,
        firstTransient: transient.path,
      },
    },
    null,
    2,
  ) + "\n",
);
console.log("file-local controls passed");
