// SPDX-License-Identifier: MIT
// Failed TypeScript files: what fails, with which reason, that the rest of
// the project is still read, and that links depending on a failed file are
// never given a definite target.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  indexProject,
  languageRegistry,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import typescript, {
  injectedExtractionFaults,
  statistics,
  typescriptModule,
} from "../dist/graph/languages/typescript/index.js";
import * as graphStore from "../dist/graph/store.js";

/**
 * Indexes `files` (twice when `twice` is set) and returns the report, the
 * stored files and every link with its text, line, outcome and target.
 * `between` runs on the store between the two indexes.
 */
async function indexFiles(
  files,
  { twice = false, between, module: language = typescript } = {},
) {
  const scratch = await mkdtemp(join(tmpdir(), "pymtheg-ts-large-"));
  const root = join(scratch, "project");
  const store = openSqliteGraphStore(join(scratch, "graph.sqlite"), "large");
  try {
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    const read = async () => {
      const report = await indexProject(
        root,
        languageRegistry([language]),
        graphStore.graphStorage(store),
      );
      const symbols = new Map(
        graphStore
          .findSymbols(store)
          .map((s) => [s.id, `${s.file}#${s.identity}`]),
      );
      const stored = new Map(graphStore.files(store).map((f) => [f.path, f]));
      const links = graphStore.links(store).map((l) => {
        const text = stored.get(l.file).text;
        const lineStart = text.lastIndexOf("\n", l.range.start - 1) + 1;
        const lineEnd = text.indexOf("\n", l.range.start);
        return {
          file: l.file,
          kind: l.kind,
          text: text.slice(l.range.start, l.range.end),
          line: text.slice(lineStart, lineEnd < 0 ? undefined : lineEnd),
          resolution: l.resolution,
          reason: l.data?.reason,
          cause: l.data?.cause ?? null,
          assumes: l.data?.assumes ?? [],
          target: l.resolution === "resolved" ? symbols.get(l.targetId) : null,
        };
      });
      return { report, stored, links };
    };
    const first = await read();
    if (!twice) return first;
    await between?.(store);
    return { first, second: await read() };
  } finally {
    graphStore.close(store);
    await rm(scratch, { recursive: true, force: true });
  }
}
const linkOn = (result, file, marker, text) => {
  const found = result.links.filter(
    (l) =>
      l.file === file &&
      l.text === text &&
      l.kind !== "contains" &&
      l.line.includes(marker),
  );
  assert.equal(
    found.length,
    1,
    `one link ${text} on ${marker}; ${file} has ${JSON.stringify(
      result.links
        .filter((l) => l.file === file && l.kind !== "contains")
        .map((l) => [l.kind, l.text, l.resolution, l.reason ?? null]),
    )}`,
  );
  return found[0];
};

/** Each failed file with the first diagnostic of its stored result. */
const failedReasons = (result) =>
  Object.fromEntries(
    result.report.failed.map((path) => [
      path,
      result.stored.get(path).result.diagnostics[0]?.message,
    ]),
  );

// microsoft/TypeScript's tests/cases: script files declare the same global
// enum in several files; reading a member whose initialiser indexes a member
// declared in another file trips the compiler's assertion. That once failed
// every file of the repository.
const MERGED_ENUM = {
  "a.ts": 'enum E { A = E["B"] }\n',
  "b.ts": "enum E { B = 1 }\n",
  "c.ts":
    '/// <reference path="a.ts" />\n/// <reference path="b.ts" />\nconst v = { x: E.A }; // trips\nfunction onlyInC() {}\n',
  "d.ts":
    '/// <reference path="c.ts" />\nfunction helper() {}\nhelper(); // unrelated-call\n',
  "e.ts": '/// <reference path="c.ts" />\nonlyInC(); // declared-in-failed\n',
  "src/lib.ts": "export function shared() {}\n",
  "src/use.ts":
    '/// <reference path="../c.ts" />\nimport { shared } from "./lib";\nshared(); // imported-call\n',
};

test("a compiler assertion fails only the file it was analysing; what it declares is never guessed", async () => {
  const { first, second } = await indexFiles(MERGED_ENUM, { twice: true });
  for (const result of [first, second]) {
    assert.deepEqual(failedReasons(result), {
      "c.ts":
        "The TypeScript compiler failed while analysing this file: Debug Failure. False expression.",
    });
    // Not a defect of pymtheg and not invalid code: never cached as content.
    assert.equal(result.stored.get("c.ts").result.failureKind, undefined);
    const unrelated = linkOn(result, "d.ts", "// unrelated-call", "helper");
    assert.equal(unrelated.target, "d.ts#helper");
    const imported = linkOn(result, "src/use.ts", "// imported-call", "shared");
    assert.equal(imported.target, "src/lib.ts#shared");
    // The program held a file it could not read: links say so.
    assert.ok(imported.assumes.includes("no-unseen-declarations"));
    // A global declared only in the failed file: failed, never guessed.
    const only = linkOn(result, "e.ts", "// declared-in-failed", "onlyInC");
    assert.equal(only.resolution, "unresolved");
    assert.equal(only.reason, "invalid-code");
  }
});

// The shapes that crashed on this repository's own sources: a member of an
// `any` receiver destructured from a parameter.
test("destructured parameters as receivers are read, and are never require bindings", async () => {
  const result = await indexFiles({
    "tsconfig.json": '{ "compilerOptions": { "allowJs": true } }\n',
    "use.ts": [
      "export class Real { run() {} }",
      "declare const rows: any[];",
      "rows.map(({ searchText, ...e }) => e.summary.slice(0)); // object-rest",
      "declare const groups: [string, any][];",
      "groups.map(([title, paths]) => paths.join(title)); // array-pattern",
      "export function Editor({ value, real }: { value: any; real: Real }) {",
      "  value.states.map(String); // annotated-object",
      "  real.run(); // annotated-resolved",
      "}",
      "",
    ].join("\n"),
    "lib.js": "exports.helper = function () {};\n",
    "req.js": [
      'const { helper } = require("./lib");',
      "helper(); // variable-binding",
      "module.exports = function ({ helper: h }) {",
      "  h.anything(); // parameter-binding",
      "};",
      "",
    ].join("\n"),
  });
  assert.deepEqual(result.report.failed, []);
  assert.equal(result.stored.get("use.ts").result.status, "clean");
  // Members of `any` have no declaration: unresolved, as the compiler says.
  for (const [marker, text] of [
    ["object-rest", "slice"],
    ["array-pattern", "join"],
    ["annotated-object", "map"],
  ])
    assert.equal(
      linkOn(result, "use.ts", `// ${marker}`, text).resolution,
      "unresolved",
      marker,
    );
  const run = linkOn(result, "use.ts", "// annotated-resolved", "run");
  assert.equal(run.target, "use.ts#Real.run");
  const parameter = linkOn(
    result,
    "req.js",
    "// parameter-binding",
    "anything",
  );
  assert.equal(parameter.resolution, "unresolved");
  assert.notEqual(parameter.reason, "untyped-require");
});

test("an internal exception is the module's fault, transient, distinct from a syntax error, and retried", async () => {
  injectedExtractionFaults.add("crash.ts");
  try {
    const { first, second } = await indexFiles(
      {
        "crash.ts": "export const fine = 1;\n",
        "broken.ts": "export const x = (;\n",
        "ok.ts": "export const ok = 2;\n",
      },
      // The defect is fixed; the file itself did not change.
      { twice: true, between: () => injectedExtractionFaults.clear() },
    );
    const crash = first.stored.get("crash.ts").result;
    assert.equal(crash.status, "failed");
    assert.equal(crash.failureKind, "transient");
    assert.match(
      crash.diagnostics[0].message,
      /^Internal error in the TypeScript module while reading crash\.ts \(a defect in pymtheg, not a problem in this file; it is retried on the next index\): injected internal fault/,
    );
    const broken = first.stored.get("broken.ts").result;
    assert.equal(broken.failureKind, "content");
    assert.match(broken.diagnostics[0].message, /^Syntax error at line 1/);
    assert.equal(first.stored.get("ok.ts").result.status, "clean");
    // Next index, same content: the file is read again, not reused.
    assert.equal(second.stored.get("crash.ts").result.status, "clean");
    assert.equal(second.stored.get("broken.ts").result.status, "failed");
  } finally {
    injectedExtractionFaults.clear();
  }
});

// A program with a failed file computes which links depend on it (taint.ts),
// walking every file. The walk has a step budget; when it is reached the
// answer is unknown, so links must not resolve as if nothing depended on the
// failed file. A link that binds the failed file directly still names it.
const WITH_FAILED_FILE = {
  "broken.js": "export function value() {}\nconst = ;\n",
  "lib.ts": "export function helper() {}\n",
  "use.ts": [
    'import { helper } from "./lib"; // import-helper',
    "helper(); // call-helper",
    'import { value } from "./broken.js"; // import-broken',
    "value(); // call-broken",
    'import * as b from "./broken.js"; // namespace-broken',
    "b.value(); // member-broken",
    "",
  ].join("\n"),
};
const brokenLinks = (result) =>
  [
    ["// import-broken", "value"],
    ["// call-broken", "value"],
    ["// member-broken", "value"],
  ].map(([marker, text]) => {
    const link = linkOn(result, "use.ts", marker, text);
    assert.equal(link.resolution, "unresolved", marker);
    assert.equal(link.reason, "invalid-code", marker);
    return marker;
  });

test("a program whose failed-file walk stays within its budget resolves as before", async () => {
  const result = await indexFiles(WITH_FAILED_FILE);
  assert.deepEqual(Object.keys(failedReasons(result)), ["broken.js"]);
  const call = linkOn(result, "use.ts", "// call-helper", "helper");
  assert.equal(call.resolution, "resolved");
  assert.equal(call.target, "lib.ts#helper");
  assert.ok(call.assumes.includes("no-unseen-declarations"));
  assert.equal(brokenLinks(result).length, 3);
});

test("a failed-file walk that reaches its budget leaves the program's links unresolved, and links into the failed file keep their cause", async () => {
  const result = await indexFiles(WITH_FAILED_FILE, {
    module: typescriptModule({ taintSteps: 1 }),
  });
  // No file fails for the budget: the caller is still read.
  assert.deepEqual(Object.keys(failedReasons(result)), ["broken.js"]);
  for (const [marker, text] of [
    ["// call-helper", "helper"],
    ["// import-helper", "helper"],
  ]) {
    const link = linkOn(result, "use.ts", marker, text);
    assert.equal(link.resolution, "unresolved", marker);
    assert.equal(link.reason, "taint-budget-exhausted", marker);
    assert.equal(link.target, null, marker);
  }
  // Direct bindings of the failed file: failed with it as the cause.
  assert.equal(brokenLinks(result).length, 3);
});

// A receiver that reaches a failed file only through other files' names.
const FAILED_AT_DEPTH = {
  "broken.ts": "export const conf = { run() {} };\nconst = ;\n",
  "dep.ts":
    'import { conf } from "./broken";\nexport function make() { return conf; }\n',
  "use.ts": 'import { make } from "./dep";\nmake().run(); // depth-call\n',
  "bad.ts": "export const thing = { m() {} };\nconst = ;\n",
  "mid.ts":
    'import { thing } from "./bad";\nexport const holder = { inner: thing };\n',
  "nested.ts":
    'import { holder } from "./mid";\nholder.inner.m(); // nested-call\n',
};
const depthLinks = (result) =>
  [
    ["use.ts", "// depth-call", "run"],
    ["nested.ts", "// nested-call", "m"],
  ].map(([file, marker, text]) => {
    const link = linkOn(result, file, marker, text);
    return [file, link.resolution, link.reason, link.cause];
  });

test("a receiver that reaches a failed file at depth keeps that cause within the walk's budget", async () => {
  const result = await indexFiles(FAILED_AT_DEPTH);
  assert.deepEqual(depthLinks(result), [
    [
      "use.ts",
      "unresolved",
      "invalid-code",
      { file: "broken.ts", via: "callee make; binding conf" },
    ],
    [
      "nested.ts",
      "unresolved",
      "invalid-code",
      { file: "bad.ts", via: "receiver holder; binding thing" },
    ],
  ]);
});

// microsoft/TypeScript's tests/cases/compiler/unreachableFlowAfterThrowing-
// ForHead1.ts, reduced: a `for` head of throwing, immediately invoked
// (generator) functions. The compiler's flow analysis of `console` in the
// body follows a cycle of flow nodes without a limit and never returns.
const NON_RETURNING = {
  "loop.ts": [
    "for ((function () { throw 1; })(); (function* () { throw 2; })(); (function* () { throw 3; })()) {",
    '  console.log("x");',
    "}",
    "",
  ].join("\n"),
  "other.ts": "export function fine() {}\nfine(); // fine-call\n",
};

test("a file whose flow analysis would not return fails with that reason, and the rest is read", async () => {
  const result = await indexFiles(NON_RETURNING);
  assert.deepEqual(Object.keys(failedReasons(result)), ["loop.ts"]);
  assert.equal(
    failedReasons(result)["loop.ts"],
    "The TypeScript compiler failed while analysing this file: its control-flow analysis would not return (the compiler follows a cycle of flow nodes from line 1, column 1 without a limit)",
  );
  const fine = linkOn(result, "other.ts", "// fine-call", "fine");
  assert.equal(fine.target, "other.ts#fine");
});

test("loops whose flow analysis returns are not failed", async () => {
  const renewals = statistics.renewals;
  const tooLarge =
    "let flag = false;\nlet scratch = 0;\n" +
    "if (flag) scratch = 1;\n".repeat(2300);
  const result = await indexFiles({
    "update.ts":
      'for (let i = 0; i < 3; (function* () { throw 3; })()) {\n  console.log("x");\n}\n',
    "condition.ts":
      'for (let i = 0; (function* () { throw 2; })(); i++) {\n  console.log("x");\n}\n',
    "ordinary.ts": "for (let i = 0; i < 3; i++) {\n  console.log(i);\n}\n",
    "of.ts":
      "for (const x of (function* () { throw 1; })()) {\n  console.log(x);\n}\n",
    "body.ts":
      "for (let i = 0; i < 3; i++) {\n  (function () { throw 1; })();\n  console.log(i);\n}\n",
    // JavaScript bodies too large for the checker's flow analysis, in the
    // program of a later file whose call needs a narrowed receiver.
    // Two immediately invoked functions trigger the check before warm-up.
    "flow-a.js": "(function () {})(); (function () {})();\n" + tooLarge,
    "flow-c.js": tooLarge,
    "flow-b.ts":
      'import "./flow-a.js";\nimport "./flow-c.js";\ninterface Left { alpha(): void }\ninterface Right { beta(): void }\nexport function use(value: Left | Right) {\n  if ("alpha" in value) value.alpha(); // narrowed-call\n}\n',
  });
  assert.deepEqual(result.report.failed, []);
  // Checking flow-a.js before extraction turns that program's flow
  // analysis off; extraction alone does not, and the receiver is narrowed.
  // The program is renewed once, and flow-c.js is then not checked.
  assert.equal(statistics.renewals - renewals, 1);
  // A later edit must remember the limit even on the file that did not hit it.
  assert.equal(result.stored.get("flow-b.ts").result.data.flowLimited, true);
  assert.equal(
    linkOn(result, "flow-b.ts", "// narrowed-call", "alpha").target,
    "flow-b.ts#Left.alpha",
  );
});

// microsoft/TypeScript's moduleElementsInWrongContext.ts: a namespace inside
// a plain block is no symbol, but its members were linked to it as their
// container, and that one invalid link failed every file of the repository.
test("members of a namespace inside a block belong to the next container out", async () => {
  const result = await indexFiles({
    "block.ts":
      "{\n  export namespace N {\n    export interface I {}\n  }\n}\n",
    "other.ts":
      "function helper() {}\nhelper(); // unrelated-call\nexport {};\n",
  });
  assert.deepEqual(result.report.failed, []);
  const contains = result.links.filter(
    (l) => l.file === "block.ts" && l.kind === "contains",
  );
  assert.deepEqual(
    contains.map((l) => [l.text, l.resolution, l.target]),
    [["export interface I {}", "resolved", "block.ts#I"]],
  );
  assert.equal(
    linkOn(result, "other.ts", "unrelated-call", "helper").target,
    "other.ts#helper",
  );
});
