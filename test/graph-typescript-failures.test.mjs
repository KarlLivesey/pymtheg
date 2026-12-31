// SPDX-License-Identifier: MIT
// Failed TypeScript files: what fails, with which reason, that the rest of
// the project is still read, and that links depending on a failed file are
// never given a definite target.
import { endlessTesting } from "../dist/graph/languages/typescript/endless-types.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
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
} from "../dist/graph/languages/typescript/index.js";
import { project } from "./graph-typescript-fixture.ts";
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
    '/// <reference path="a.ts" />\n/// <reference path="b.ts" />\nconst v = { x: E.A };\nv.x.toFixed(); // trips\nfunction onlyInC() {}\n',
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

test("a link that binds a failed file names it, and the program's others resolve", async () => {
  const result = await indexFiles(WITH_FAILED_FILE);
  assert.deepEqual(Object.keys(failedReasons(result)), ["broken.js"]);
  const call = linkOn(result, "use.ts", "// call-helper", "helper");
  assert.equal(call.resolution, "resolved");
  assert.equal(call.target, "lib.ts#helper");
  assert.ok(call.assumes.includes("no-unseen-declarations"));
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

test("a receiver that reaches a failed file at depth keeps that cause", async () => {
  const result = await indexFiles(FAILED_AT_DEPTH);
  assert.deepEqual(depthLinks(result), [
    [
      "use.ts",
      "unresolved",
      "invalid-code",
      { file: "broken.ts", via: "binding conf" },
    ],
    [
      "nested.ts",
      "unresolved",
      "invalid-code",
      { file: "bad.ts", via: "binding thing" },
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
    // Both files' repeated top-level calls make the module check them first.
    "flow-a.js": "(function () {})(); (function () {})();\n" + tooLarge,
    "flow-c.js": "(function () {})(); (function () {})();\n" + tooLarge,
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

test("a file whose types the compiler gives up on keeps what it has, asks for no more, and costs the others nothing", async () => {
  // As if the compiler gave up after one type it makes by an argument.
  const { givesUp } = endlessTesting;
  endlessTesting.givesUp = 1;
  try {
    const each = (call) =>
      ["a", "b", "c", "d"].map((key) => call(key) + "\n").join("");
    const box =
      "interface Box<T> {\n  get(): T;\n}\ndeclare function box<T>(x: T): Box<T>;\n";
    const dear = each(
      (key) => `box({ ${key}: new One() }).get().${key}.run();`,
    );
    await project(
      {
        "tsconfig.json":
          '{"compilerOptions":{"types":[],"lib":["es5"],"noImplicitAny":false}}',
        "one.ts":
          "export class One {\n  run() {}\n}\nexport class Two {\n  run() {}\n}\nexport const last = 1;\n",
        // As dear, and each has its answer.
        "dear.ts": `import { One } from "./one";\n${box}${dear}`,
        "endless.ts": `import { last, One, Two } from "./one";\nimport { kit, start, stop } from "./start";\n${box}${each((key) => `type Endless${key}<T> = T extends object ? Endless${key}<{ in: T }> : never;\ndeclare function endless${key}<T>(x: T): Endless${key}<T>;`)}start(new Two());\n${dear}${each((key) => `endless${key}({ in: 1 }).more.run();`)}box({ e: new One() }).get().e.run();\nstop(new Two());\nkit.go();\nvoid last;\n`,
        // What it is given, only its callers say.
        "start.ts":
          "export function start(x) {\n  x.run();\n}\nexport function stop(x) {\n  x.run();\n}\nfunction go(x) {\n  x?.run();\n}\nexport const kit = { go };\n",
        "other.ts": 'import { One } from "./one";\nnew One().run();\n',
      },
      async (graph, report) => {
        assert.deepEqual(report.failed, []);
        const runs = (path) => {
          const { text, result } = graphStore.getFile(graph.store, path);
          return graphStore
            .links(graph.store)
            .filter(
              ({ file, range, kind }) =>
                file === path &&
                kind === "calls" &&
                /\brun$/.test(text.slice(range.start, range.end)),
            )
            .sort((a, b) => a.range.start - b.range.start)
            .map((link) => [
              link.data.reason ?? null,
              graph.target(link),
              result.status,
            ]);
        };
        const one = [null, "one.ts#One.run"];
        assert.deepEqual(runs("dear.ts"), Array(4).fill([...one, "clean"]));
        const answers = runs("endless.ts");
        assert.equal(answers.length, 9);
        assert.deepEqual(
          answers.slice(0, 4),
          Array(4).fill([...one, "partial"]),
        );
        assert.equal(answers.at(-1)[0], "compiler-limit");
        // A name alone needs no type.
        const named = graph.links("endless.ts", "last");
        assert.ok(named.length);
        for (const { data } of named) assert.match(data.targets[0].key, /last/);
        assert.match(
          graphStore
            .getFile(graph.store, "endless.ts")
            .result.diagnostics.map(({ message }) => message)
            .join(),
          /gave up on some types/,
        );
        // What it hands over before is known; after it, that it does.
        const kept = graphStore
          .links(graph.store)
          .filter(({ file, kind }) => file === "start.ts" && kind === "calls")
          .sort((a, b) => a.range.start - b.range.start)
          .map(({ data }) => data.targets?.map(({ key }) => key));
        assert.deepEqual(kept, [["method:Two.run"], undefined, undefined]);
        // A call without arguments is one of its callers too.
        const db = new DatabaseSync(graph.database, { readOnly: true });
        const about = db
          .prepare(
            "SELECT k.key FROM fact_key k JOIN file f ON f.id = k.file WHERE f.path = 'endless.ts'",
          )
          .all()
          .map(({ key }) => key);
        db.close();
        assert.ok(
          about.some((key) => key.includes("kit")),
          about.join(),
        );
        assert.equal(runs("other.ts")[0][1], "one.ts#One.run");
      },
    );
  } finally {
    endlessTesting.givesUp = givesUp;
  }
});
