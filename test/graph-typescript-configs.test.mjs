// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { project, clean } from "./graph-typescript-fixture.ts";
import * as graphStore from "../dist/graph/store.js";
import { graphWork, resetGraphWork } from "../dist/graph/work.js";
import { GRAPH_HEAP_MB } from "../dist/graph/worker-heap.js";
import { statistics } from "../dist/graph/languages/typescript/index.js";
import { sharingTesting } from "../dist/graph/languages/typescript/shared-projects.js";

const EVERY = [
  "a.ts",
  "global.ts",
  "led.ts",
  "lib/f.ts",
  "mid.ts",
  "pkg/own/i.ts",
  "seen.ts",
  "use.ts",
];
test("a broken config fails only the files it governs, one whose base is not there stands for the rest, and neither is silently ignored", async () => {
  await project(
    {
      "tsconfig.json": JSON.stringify({
        extends: "./tsconfig.base.json",
        compilerOptions: { target: "es2018" },
      }),
      "a.ts": "export const a = 1;\n",
      "lib/f.ts": "export function f() {}\nexport class F {\n  go() {}\n}\n",
      "pkg/own/package.json": '{"name":"own","types":"./i.ts"}',
      "pkg/own/i.ts":
        "export function save() {}\nexport class S {\n  put() {}\n}\n",
      "mid.ts": 'export * from "own";\n',
      "global.ts": "function everywhere() {}\n",
      "seen.ts": "everywhere();\n",
      "led.ts":
        'import { save, S } from "own";\nimport { S as Mid } from "./mid";\nimport { F } from "./lib/f";\nsave();\nnew S().put();\nnew Mid();\nnew F().go();\n',
      "package.json": '{"private":true,"workspaces":["pkg/*"]}',
      "node_modules/dep/package.json":
        '{"name":"dep","version":"1.0.0","exports":{".":{"types":"./new.d.ts"}},"types":"./old.d.ts"}',
      "node_modules/dep/new.d.ts": "export declare function now(): number[];\n",
      "node_modules/dep/old.d.ts": "export declare function then(): void;\n",
      "use.ts":
        'import { now } from "dep";\nimport { f } from "./lib/f";\nimport { f as g } from "$lib/f";\nf();\nnow().at(0);\ng();\n',
    },
    async (graph, report) => {
      assert.deepEqual(report.analysisErrors, []);
      assert.deepEqual(report.failed, []);
      const { status, diagnostics } = graphStore.getFile(
        graph.store,
        "a.ts",
      ).result;
      assert.equal(status, "partial");
      assert.match(
        diagnostics[0].message,
        /tsconfig\.json extends "\.\/tsconfig\.base\.json", which is not there/,
      );
      // What nobody says is as for files without a config: how packages are
      // found, and the language's library. A name only the base could lead
      // somewhere stays open.
      const call = (name) => graph.link("use.ts", name, "calls");
      assert.equal(graph.target(call("f")), "lib/f.ts#f");
      assert.equal(call("now").data.libraryFacts[0].symbol, "now");
      assert.equal(
        call("at").data.libraryFacts[0].symbol,
        "Array.prototype.at",
      );
      assert.equal(call("g").resolution, "unresolved");
      // The base could lead a name that is not relative elsewhere (`paths`): a
      // file of the project found by one is only possible, through a relative
      // file too; a link out of the project says what it rests on.
      for (const name of ["save", "put", "Mid"]) {
        const { resolution, data } = graph.link("led.ts", name, "calls");
        assert.equal(resolution, "unresolved", name);
        assert.equal(data.reason, "incomplete-config", name);
        assert.deepEqual(
          data.targets.map(({ file }) => file),
          ["pkg/own/i.ts"],
          name,
        );
      }
      // Which files there are can stand in the base alone (`include`).
      const seen = graph.link("seen.ts", "everywhere", "calls");
      assert.equal(seen.resolution, "unresolved");
      assert.equal(seen.data.targets[0].file, "global.ts");
      const relative = graph.link("led.ts", "go", "calls");
      assert.equal(graph.target(relative), "lib/f.ts#F.go");
      assert.equal(relative.data.assumes, undefined);
      for (const name of ["now", "at"])
        assert.deepEqual(call(name).data.assumes, [
          "config-base-not-there: tsconfig.base.json",
        ]);
      // Adding the base repairs the analysis.
      await graph.write("tsconfig.base.json", "{}");
      await graph.write(
        "tsconfig.json",
        JSON.stringify({ extends: "./tsconfig.base.json" }),
      );
      const repaired = await graph.reindex();
      clean(repaired);
      assert.deepEqual(repaired.failed, []);
      // A malformed config.
      await graph.write("tsconfig.json", "{ broken");
      const malformed = await graph.reindex();
      assert.deepEqual(malformed.failed, EVERY);
      assert.match(
        graphStore.getFile(graph.store, "a.ts").result.diagnostics[0].message,
        /Unreadable TypeScript config tsconfig\.json/,
      );
      // A malformed base config fails the config that extends it.
      await graph.write(
        "tsconfig.json",
        JSON.stringify({ extends: "./tsconfig.base.json" }),
      );
      await graph.write("tsconfig.base.json", "{ nope");
      const badBase = await graph.reindex();
      assert.deepEqual(badBase.failed, EVERY);
      assert.match(
        graphStore.getFile(graph.store, "a.ts").result.diagnostics[0].message,
        /extends tsconfig\.base\.json, which is unreadable/,
      );
      // A config that is not valid UTF-8 fails capture (core-reported, module-wide).
      await graph.write("tsconfig.json", Buffer.from([0x7b, 0xff, 0x7d]));
      const unreadable = await graph.reindex();
      assert.equal(unreadable.analysisErrors.length, 1);
      assert.ok(unreadable.failed.includes("tsconfig.json"));
      // A missing project reference is only a note: references are not used for resolution.
      await graph.write(
        "tsconfig.json",
        JSON.stringify({ references: [{ path: "./pkg" }] }),
      );
      const reference = await graph.reindex();
      clean(reference);
      assert.deepEqual(reference.failed, []);
      assert.equal(
        graphStore.getFile(graph.store, "a.ts").result.status,
        "clean",
      );
      assert.match(
        graphStore.getFile(graph.store, "a.ts").result.data.configNotes[0],
        /references "\.\/pkg", which is missing/,
      );
    },
  );
});

// Workspace with two packages; each case breaks only packages/a.
const twoPackages = (overrides) => ({
  "package.json": JSON.stringify({ private: true, workspaces: ["packages/*"] }),
  "packages/a/package.json": JSON.stringify({
    name: "@w/a",
    main: "./src/index.ts",
  }),
  "packages/a/tsconfig.json": JSON.stringify({ include: ["src"] }),
  "packages/a/src/index.ts": "export function fromA() {}\n",
  "packages/b/package.json": JSON.stringify({
    name: "@w/b",
    main: "./src/index.ts",
  }),
  "packages/b/tsconfig.json": JSON.stringify({ include: ["src"] }),
  "packages/b/src/index.ts": "export function local() {}\n",
  "packages/b/src/use.ts":
    'import { local } from "./index";\nimport { fromA } from "@w/a";\nlocal();\nfromA();\n',
  ...overrides,
});
for (const [name, overrides, cause] of [
  [
    "an unparsable package manifest",
    { "packages/a/package.json": "{ not json" },
    /Unreadable package manifest packages\/a\/package\.json/,
  ],
  [
    "an invalid extends value",
    {
      "packages/a/tsconfig.json": JSON.stringify({
        extends: 7,
        include: ["src"],
      }),
    },
    /invalid extends value/,
  ],
])
  test(`${name} in one package fails only that package's files`, async () => {
    await project(twoPackages(overrides), async (graph, report) => {
      assert.deepEqual(report.analysisErrors, []);
      assert.deepEqual(report.resolutionErrors, []);
      assert.deepEqual(report.failed, ["packages/a/src/index.ts"]);
      assert.match(
        graphStore.getFile(graph.store, "packages/a/src/index.ts").result
          .diagnostics[0].message,
        cause,
      );
      assert.equal(
        graphStore.getFile(graph.store, "packages/b/src/use.ts").result.status,
        "clean",
      );
      assert.equal(
        graph.target(graph.link("packages/b/src/use.ts", "local", "calls")),
        "packages/b/src/index.ts#local",
      );
      // A link into the failed package keeps its name and stays unresolved.
      const into = graph.link("packages/b/src/use.ts", "fromA", "calls");
      assert.equal(into.resolution, "unresolved");
      assert.equal(into.targetName, "fromA");
    });
  });

test("a missing project reference fails nothing", async () => {
  await project(
    twoPackages({
      "packages/a/tsconfig.json": JSON.stringify({
        include: ["src"],
        references: [{ path: "../c" }],
      }),
    }),
    async (graph, report) => {
      clean(report);
      assert.deepEqual(report.failed, []);
      assert.equal(
        graph.target(graph.link("packages/b/src/use.ts", "fromA", "calls")),
        "packages/a/src/index.ts#fromA",
      );
    },
  );
});

test("a broken config fails its subtree but not files owned by a deeper valid config", async () => {
  await project(
    {
      "tsconfig.json": "{ broken",
      "top.ts": "export const top = 1;\n",
      "inner/tsconfig.json": "{}",
      "inner/ok.ts": "export const ok = 1;\n",
    },
    async (graph, report) => {
      assert.deepEqual(report.analysisErrors, []);
      assert.deepEqual(report.failed, ["top.ts"]);
      assert.equal(
        graphStore.getFile(graph.store, "inner/ok.ts").result.status,
        "clean",
      );
    },
  );
});

test("options the compiler throws on, with or without a file, fail only that config's files", async () => {
  const good = "export function good(): void {}\ngood();\n";
  await project(
    {
      "bad/tsconfig.json": '{"compilerOptions":{"paths":{"foo":["./x",null]}}}',
      "bad/one.ts": good,
      "bad/two.ts": 'import "foo";\n',
      "good/tsconfig.json": "{}",
      "good/use.ts": good,
    },
    (graph, report) => {
      assert.deepEqual(report.failed, ["bad/one.ts", "bad/two.ts"]);
      assert.equal(
        graph.target(graph.link("good/use.ts", "good", "calls")),
        "good/use.ts#good",
      );
    },
  );
});

test("a config extending an external package is reported as a limitation on its files", async () => {
  await project(
    {
      "tsconfig.json": JSON.stringify({
        extends: "@tsconfig/node20/tsconfig.json",
        include: ["src"],
      }),
      "src/a.ts": "export const a = 1;\n",
      "other.ts": "export const b = 1;\n",
    },
    async (graph, report) => {
      assert.deepEqual(report.analysisErrors, []);
      assert.deepEqual(report.partial, ["src/a.ts"]);
      assert.match(
        graphStore.getFile(graph.store, "src/a.ts").result.diagnostics[0]
          .message,
        /external package; node_modules is never captured/,
      );
      // other.ts is not included by any config: inferred project, clean.
      assert.equal(
        graphStore.getFile(graph.store, "other.ts").result.data.project,
        null,
      );
    },
  );
});

/** Everything stored of a graph: files, symbols, links, context files. */
const rows = (graph) =>
  [
    graphStore.files(graph.store),
    graphStore.findSymbols(graph.store, {}),
    graphStore.links(graph.store),
    // Stamps name each run's own files; the bytes read must agree.
    graphStore
      .contexts(graph.store)
      .map(({ path, hash, status, text }) => ({ path, hash, status, text })),
  ].map((list) => list.map((row) => JSON.stringify(row)).sort());

const severalProjects = {
  "tsconfig.json": JSON.stringify({
    files: [],
    references: [{ path: "./packages/a" }, { path: "./packages/b" }],
  }),
  "packages/a/tsconfig.json": JSON.stringify({
    compilerOptions: {
      composite: true,
      baseUrl: ".",
      paths: { "#dep": ["src/dep.ts"] },
    },
    include: ["src"],
  }),
  "packages/b/tsconfig.json": JSON.stringify({
    compilerOptions: {
      composite: true,
      baseUrl: ".",
      paths: { "#dep": ["lib/dep.ts"] },
    },
    include: ["src", "lib"],
  }),
  "packages/a/src/dep.ts": "export function dep() {}\n",
  "packages/a/src/main.ts": 'import { dep } from "#dep";\ndep();\n',
  "packages/b/lib/dep.ts": "export function dep() {}\n",
  "packages/b/src/main.ts": 'import { dep } from "#dep";\ndep();\n',
};
test("several tsconfig projects in one repository each resolve by their own settings", async () => {
  await project(severalProjects, async (graph, report) => {
    clean(report);
    assert.equal(
      graph.target(graph.link("packages/a/src/main.ts", "dep", "calls")),
      "packages/a/src/dep.ts#dep",
    );
    assert.equal(
      graph.target(graph.link("packages/b/src/main.ts", "dep", "calls")),
      "packages/b/lib/dep.ts#dep",
    );
    assert.equal(
      graphStore.getFile(graph.store, "packages/a/src/main.ts").result.data
        .project,
      "packages/a/tsconfig.json",
    );
    assert.equal(
      graphStore.getFile(graph.store, "packages/b/src/main.ts").result.data
        .project,
      "packages/b/tsconfig.json",
    );
  });
  // Two projects differing only in isolatedModules parse a shared script
  // apart: under it (project 0, analysed first) the script collects the
  // JSX runtime its pragma names, so the runtime's global is declared
  // there and not in project a, where a call to it finds no target.
  const jsx = { jsx: "preserve", moduleDetection: "legacy" };
  await project(
    {
      "package.json": JSON.stringify({
        name: "runtime-fixture",
        private: true,
        dependencies: { "demo-runtime": "1.0.0" },
      }),
      "node_modules/demo-runtime/package.json": JSON.stringify({
        name: "demo-runtime",
        version: "1.0.0",
      }),
      "node_modules/demo-runtime/jsx-runtime.d.ts":
        "declare global {\n  function warmOnly(): void;\n}\nexport {};\n",
      "a/tsconfig.json": JSON.stringify({ compilerOptions: jsx }),
      "a/shared.tsx":
        "/** @jsxImportSource demo-runtime */\nconst view = <div />;\n",
      "a/main.ts": "export function main(): void {\n  warmOnly();\n}\n",
      "0/tsconfig.json": JSON.stringify({
        compilerOptions: { ...jsx, isolatedModules: true },
      }),
      "0/c.ts":
        '/// <reference path="../a/shared.tsx" />\nexport const c = 1;\n',
    },
    async (graph) => {
      const call = graph.link("a/main.ts", "warmOnly", "calls");
      assert.equal(graph.target(call), null);
      assert.equal(call.data.targets, undefined);
      assert.equal(call.data.libraryFacts, undefined);
    },
  );
  // Spread over workers capped at a small heap, the worker analysing one
  // project runs out of memory: that project is retried alone with the
  // full heap, and every row is as the analysis in one thread gives it.
  // Two projects only probe an installed declaration (noResolve) before a
  // later one reads it: it is stored with its hash, as in one thread.
  const withInstalled = {
    ...severalProjects,
    "node_modules/dep/package.json": '{"name":"dep","types":"index.d.ts"}',
    "node_modules/dep/index.d.ts": "export declare function dep(): void;\n",
    ...Object.fromEntries(
      ["0", "1", "c"].flatMap((name) => [
        [
          `packages/${name}/tsconfig.json`,
          JSON.stringify({
            compilerOptions: { noResolve: name !== "c" },
            include: ["src"],
          }),
        ],
        [`packages/${name}/src/use.ts`, 'import { dep } from "dep";\ndep();\n'],
      ]),
    ),
  };
  let inOneThread;
  await project(withInstalled, async (graph) => {
    inOneThread = rows(graph);
  });
  // The other of the two then ends too, and larger ones follow: at least one,
  // and the one that runs alone.
  process.env.PYMTHEG_TEST_TS_OUT_OF_MEMORY_GROUP = "packages/a/tsconfig.json";
  resetGraphWork();
  try {
    await project(withInstalled, async (graph) => {
      assert.deepEqual(rows(graph), inOneThread);
    });
    const { counts } = graphWork;
    assert.equal(counts["analyze.typescript.workersLarger"], 1);
    assert.ok(counts["analyze.typescript.workers"] >= 4);
  } finally {
    delete process.env.PYMTHEG_TEST_TS_OUT_OF_MEMORY_GROUP;
  }
  // A worker killed on that project: it is retried
  // alone, the same. Killed alone too, only that project's files fail (for
  // now); every other row stays.
  process.env.PYMTHEG_TEST_TS_CRASH_GROUP = "packages/a/tsconfig.json";
  try {
    await project(withInstalled, async (graph) => {
      assert.deepEqual(rows(graph), inOneThread);
    });
    process.env.PYMTHEG_TEST_TS_CRASH_ALONE = "1";
    await project(withInstalled, async (graph) => {
      const others = (lists) =>
        lists.map((list) => list.filter((row) => !row.includes("packages/a/")));
      assert.deepEqual(others(rows(graph)), others(inOneThread));
      for (const path of ["packages/a/src/dep.ts", "packages/a/src/main.ts"])
        assert.match(
          graphStore.getFile(graph.store, path).result.diagnostics[0].message,
          /packages\/a\/tsconfig\.json ended its worker \(signal SIGKILL\)/,
        );
    });
  } finally {
    delete process.env.PYMTHEG_TEST_TS_CRASH_GROUP;
    delete process.env.PYMTHEG_TEST_TS_CRASH_ALONE;
  }
  // The second worker killed as it starts: the first does the work, and no
  // other starts beside it, least of all with the full heap.
  process.env.PYMTHEG_TEST_TS_KILL_STARTING = "1";
  resetGraphWork();
  try {
    await project(withInstalled, async (graph) => {
      assert.deepEqual(rows(graph), inOneThread);
    });
    assert.equal(graphWork.counts["analyze.typescript.workers"], 2);
    const caps = graphWork.counts["analyze.typescript.worker-heap-mb"];
    assert.ok(caps < GRAPH_HEAP_MB, `workers started with ${caps} MiB`);
  } finally {
    delete process.env.PYMTHEG_TEST_TS_KILL_STARTING;
  }
  // Many small projects, most without a config: all folders are listed in one
  // go, and what types there are is asked once where the same places are looked
  // in, here the root's, and the root's and p0's.
  const types = (name) => ({
    [`${name}/index.d.ts`]: "export {};\n",
    [`${name}/package.json`]: '{"name":"@types/any","types":"index.d.ts"}',
  });
  // (Any of these makes the analysis start its workers.)
  process.env.PYMTHEG_TEST_TS_OUT_OF_MEMORY_GROUP = "none";
  resetGraphWork();
  try {
    await project(
      {
        ...types("node_modules/@types/one"),
        ...types("p0/node_modules/@types/two"),
        "own/tsconfig.json": '{"include":["**/*"]}',
        "own/deep/use.ts": "export {};\n",
        ...Object.fromEntries(
          Array.from({ length: 12 }, (_, at) => [
            [`p${at}/package.json`, `{"name":"p${at}"}`],
            [`p${at}/use.js`, `function go${at}() {}\ngo${at}();\n`],
          ]).flat(),
        ),
      },
      (graph) =>
        assert.equal(
          graph.target(graph.link("p11/use.js", "go11", "calls")),
          "p11/use.js#go11",
        ),
    );
  } finally {
    delete process.env.PYMTHEG_TEST_TS_OUT_OF_MEMORY_GROUP;
  }
  const { counts } = graphWork;
  assert.equal(counts["typescript.foldersListed"], 1);
  assert.equal(counts["typescript.typePackagesAsked"], 2);
  // A worker whose end is seen before its channel's is waited for.
  const waited = spawnSync(
    process.execPath,
    [fileURLToPath(new URL("./graph-late-channel-child.mjs", import.meta.url))],
    { encoding: "utf8" },
  );
  assert.equal(waited.stdout, "waited\n", waited.stderr);
  assert.equal(waited.status, 0);
});

/** Projects of the same settings; `apart` gives each another value of an
 * option none of their answers depends on, so none shares a program. */
const alikeProjects = (apart) => {
  let count = 0;
  const config = (options = {}) =>
    JSON.stringify({
      compilerOptions: {
        allowJs: true,
        ...(apart ? { jsxFactory: `h${++count}` } : {}),
        ...options,
      },
    });
  const model = "../shared/model";
  const own = (name, from, to) => ({
    [`${name}/tsconfig.json`]: config({
      module: "nodenext",
      rootDir: from,
      outDir: to,
    }),
    [`${name}/package.json`]: JSON.stringify({
      name,
      type: "module",
      exports: { ".": `./${to}/index.js` },
      imports: { "#own": `./${to}/index.js` },
    }),
    [`${name}/${from}/index.ts`]: "export function self(): void {}\n",
    [`${name}/${from}/use.ts`]: `import { self } from "${name}";\nimport { self as inner } from "#own";\nself();\ninner();\n`,
  });
  const kit = (name, options) => ({
    [`${name}/tsconfig.json`]: config({
      module: "esnext",
      moduleResolution: "bundler",
      ...options,
    }),
    [`${name}/use.ts`]: 'import { viaExports } from "kit";\nviaExports();\n',
  });
  const alias = (name, options) => ({
    [`${name}/tsconfig.json`]: config({
      paths: { "~/*": ["./src/*"] },
      ...options,
    }),
    [`${name}/src/dep.ts`]: "export function dep(): void {}\n",
    [`${name}/src/use.ts`]: 'import { dep } from "~/dep";\ndep();\n',
  });
  // A type package in each project's own version, that only a file names:
  // the project's own, or an installed one all load. Without a config the
  // options are the very same. With settings no other project has: the
  // compiler looks from the folder of the first project of a program, and only
  // then from the file's.
  const versioned = (name, version, options) => ({
    ...(options
      ? { [`${name}/tsconfig.json`]: config({ target: "es2019", ...options }) }
      : { [`${name}/package.json`]: JSON.stringify({ name }) }),
    [`${name}/use.ts`]: options
      ? '/// <reference types="named" />\nnamed();\nexport {};\n'
      : 'import "names";\nnamed();\n',
    [`${name}/node_modules/@types/named/package.json`]: JSON.stringify({
      name: "@types/named",
      version,
      types: "index.d.ts",
    }),
    [`${name}/node_modules/@types/named/index.d.ts`]:
      "declare function named(): void;\n",
  });
  const way = (name) => ({
    ...alias(name, { target: "es2018" }),
    [`${name}/src/use.ts`]: 'import { dep } from "../../way/common";\ndep();\n',
  });
  // Both install one version of a package, which re-exports another one that
  // each has in a version of its own.
  const copies = (name, version) => ({
    [`${name}/tsconfig.json`]: config(),
    [`${name}/use.ts`]: 'import { call } from "adapter";\ncall().answer();\n',
    ...Object.fromEntries(
      [
        ["adapter", "1.0.0", 'export * from "api";\n'],
        [
          "api",
          version,
          "export interface Answer { answer(): void }\nexport declare function call(): Answer;\n",
        ],
      ].flatMap(([kind, at, text]) => [
        [
          `${name}/node_modules/${kind}/package.json`,
          JSON.stringify({ name: kind, version: at, types: "index.d.ts" }),
        ],
        [`${name}/node_modules/${kind}/index.d.ts`, text],
      ]),
    ),
  });
  // Overloads of a global merge in the order a project loads their files.
  const overload = (name) =>
    `export {};\ndeclare global {\n  interface ${name} { go(): void; still(): void }\n  function select(n: number): ${name};\n}\n`;
  // Which member of a union an inference takes does not follow that order.
  const ordered = (name, first, second) => ({
    [`${name}/tsconfig.json`]: config(),
    [`${name}/use.ts`]: `import "../order/${first}";\nimport "../order/${second}";\nselect(1).go();\ndeclare function given<T>(take: (value: T) => void): T;\ntype Each<T> = T extends unknown ? (value: T) => void : never;\ndeclare const either: Each<One | Two>;\ngiven(either).still();\n`,
  });
  const beside = (name) => ({
    [`${name}/tsconfig.json`]: JSON.stringify({
      ...JSON.parse(config({ types: ["./local"] })),
      files: ["use.ts"],
    }),
    [`${name}/local.d.ts`]: "declare function local(): void;\n",
    [`${name}/use.ts`]: "export {};\nlocal();\n",
  });
  // Type packages merge in the order of `types`, whatever names one earlier.
  const typed = (name, type) => ({
    [`typed/node_modules/@types/${name}/package.json`]: JSON.stringify({
      name: `@types/${name}`,
      version: "1.0.0",
      types: "index.d.ts",
    }),
    [`typed/node_modules/@types/${name}/index.d.ts`]: overload(type),
  });
  const packaged = (name, before) => ({
    [`${name}/tsconfig.json`]: config({ types: ["first", "second"] }),
    [`${name}/use.ts`]: `${before}export {};\nselect(1).go();\n`,
  });
  return {
    ...typed("first", "First"),
    ...typed("second", "Second"),
    ...packaged("typed/a", '/// <reference types="second" />\n'),
    ...packaged("typed/b", ""),
    // A global read by a key, which a package can hold, also escaped.
    "app/tsconfig.json": config(),
    "app/declare.ts":
      "export {};\ndeclare global { var __APP__: { start(): void } }\n",
    "keyed/tsconfig.json": config(),
    "keyed/use.ts": 'import { key } from "sdk";\nglobalThis[key].start();\n',
    "keyed/node_modules/sdk/package.json": JSON.stringify({
      name: "sdk",
      version: "1.0.0",
      types: "index.d.ts",
    }),
    "keyed/node_modules/sdk/index.d.ts":
      'export declare const key = "\\u005f_APP__";\n',
    ...copies("copy-a", "1.0.0"),
    ...copies("copy-b", "2.0.0"),
    ...versioned("named-a", "1.0.0", { types: [] }),
    ...versioned("named-b", "2.0.0", { types: [] }),
    ...versioned("found-a", "1.0.0", {}),
    ...versioned("found-b", "2.0.0", {}),
    ...versioned("loose-a", "1.0.0"),
    ...versioned("loose-b", "2.0.0"),
    "node_modules/names/package.json": '{"name":"names","types":"index.d.ts"}',
    "node_modules/names/index.d.ts":
      '/// <reference types="named" />\nexport {};\n',
    // A file both load names what each one's `paths`, written alike, lead to.
    "way/common.ts": 'export { dep } from "~/dep";\n',
    ...way("way-a"),
    ...way("way-b"),
    "order/tsconfig.json": config(),
    "order/one.ts": overload("One"),
    "order/two.ts": overload("Two"),
    ...ordered("order-a", "one", "two"),
    ...ordered("order-b", "two", "one"),
    // Turns the default libraries off, for its own project only.
    "bare/tsconfig.json": config(),
    "bare/use.ts":
      '/// <reference no-default-lib="true"/>\nexport const bare = "a".trim();\n',
    "library/tsconfig.json": config(),
    "library/use.ts": 'export const trimmed = "a".trim();\n',
    // An element is typed by a global no file has to name.
    "jsx-a/tsconfig.json": config(),
    "jsx-a/types.ts":
      "export {};\ndeclare global {\n  namespace JSX { interface Element { close(): void } interface IntrinsicElements { box: { wide: boolean } } }\n}\n",
    "jsx-b/tsconfig.json": config(),
    "jsx-b/use.tsx": "export {};\n(<box wide />).close();\n",
    ...beside("beside-a"),
    ...beside("beside-b"),
    "shared/tsconfig.json": config(),
    "shared/model.ts":
      "export interface Model { base(): void }\nexport declare const model: Model;\n",
    "one/tsconfig.json": config(),
    "one/use.ts": `import { model } from "${model}";\nmodel.base();\n`,
    "two/tsconfig.json": config(),
    "two/use.ts": `import { model } from "${model}";\nmodel.base();\n`,
    // Both hand over a type of one library, and one of them another beside it.
    "shared/take.js": "export function take(value) { value.clear(); }\n",
    "one/give.ts": 'import { take } from "../shared/take";\ntake("a");\n',
    "two/give.ts":
      'import { take } from "../shared/take";\ntake("a");\ntake(/a/);\n',
    // Sees neither the script's name nor the member another project adds.
    "three/tsconfig.json": config(),
    "three/use.ts": `import { model } from "${model}";\nmodel.added();\nmarker();\nglobal.flag();\n`,
    "script/tsconfig.json": config(),
    "script/names.ts": "function marker(): void {}\n",
    "script/use.ts": "export {};\nmarker();\n",
    "adds/tsconfig.json": config(),
    "adds/more.ts": `import "${model}";\ndeclare module "${model}" { interface Model { added(): void } }\n`,
    "adds/use.ts": `import "./more";\nimport { model } from "${model}";\nmodel.added();\n`,
    "writes/tsconfig.json": config(),
    "writes/set.js": "export {};\nglobal.flag = () => 1;\n",
    // The package gives its types to a compiler that reads its exports only.
    "node_modules/kit/package.json": JSON.stringify({
      name: "kit",
      version: "1.0.0",
      types: "main.d.ts",
      exports: { ".": { types: "./exported.d.ts" } },
    }),
    "node_modules/kit/main.d.ts": "export declare function viaMain(): void;\n",
    "node_modules/kit/exported.d.ts":
      "export declare function viaExports(): void;\n",
    ...kit("kit-a", {}),
    ...kit("kit-b", { resolvePackageJsonExports: false }),
    ...own("own-a", "src", "dist"),
    ...own("own-b", "lib", "out"),
    ...alias("alias-a"),
    ...alias("alias-b"),
  };
};

test("projects of the same settings share a program where nothing tells them apart, and each resolves as in its own", async () => {
  const analysed = async (files) => {
    const before = statistics.programs;
    let result;
    await project(files, async (graph, report) => {
      result = {
        failed: report.failed,
        programs: statistics.programs - before,
        // But for the configs themselves, which differ.
        rows: rows(graph).slice(0, 3),
        target: (file, name) => graph.target(graph.link(file, name, "calls")),
      };
      result.versions = ["copy-a", "copy-b"].map(
        (name) =>
          graph.link(`${name}/use.ts`, "answer", "calls").libraries[0].version,
      );
      result.named = ["named", "found", "loose"].map((name) =>
        ["a", "b"].map(
          (each) =>
            graph.link(`${name}-${each}/use.ts`, "named", "calls").libraries[0]
              .version,
        ),
      );
      result.packages = ["typed/a", "typed/b"].map(
        (name) =>
          graph.link(`${name}/use.ts`, "go", "calls").libraries[0].symbol,
      );
      result.trims = ["bare", "library"].map(
        (name) => graph.link(`${name}/use.ts`, "trim", "calls").resolution,
      );
      result.kits = ["kit-a", "kit-b"].map(
        (name) =>
          graph.link(`${name}/use.ts`, "viaExports", "calls").resolution,
      );
      result.targets = [
        ["one/use.ts", "base"],
        ["three/use.ts", "added"],
        ["three/use.ts", "marker"],
        ["script/use.ts", "marker"],
        ["adds/use.ts", "added"],
        ["own-a/src/use.ts", "self"],
        ["own-b/lib/use.ts", "self"],
        ["own-a/src/use.ts", "inner"],
        ["own-b/lib/use.ts", "inner"],
        ["alias-a/src/use.ts", "dep"],
        ["alias-b/src/use.ts", "dep"],
        ["way-a/src/use.ts", "dep"],
        ["way-b/src/use.ts", "dep"],
        ["order-a/use.ts", "go"],
        ["order-b/use.ts", "go"],
        ["order-a/use.ts", "still"],
        ["order-b/use.ts", "still"],
        ["keyed/use.ts", "start"],
        ["beside-a/use.ts", "local"],
        ["beside-b/use.ts", "local"],
      ].map(([file, name]) => result.target(file, name));
    });
    return result;
  };
  const alone = await analysed(alikeProjects(true));
  assert.equal(alone.programs, 39);
  const shared = await analysed(alikeProjects(false));
  assert.ok(shared.programs < alone.programs - 2, `${shared.programs}`);
  assert.deepEqual(shared.targets, [
    "shared/model.ts#Model.base",
    null,
    null,
    "script/names.ts#marker",
    'adds/more.ts#"../shared/model".Model.added',
    "own-a/src/index.ts#self",
    "own-b/lib/index.ts#self",
    "own-a/src/index.ts#self",
    "own-b/lib/index.ts#self",
    "alias-a/src/dep.ts#dep",
    "alias-b/src/dep.ts#dep",
    "way-a/src/dep.ts#dep",
    "way-b/src/dep.ts#dep",
    // The overloads of the file loaded last come first.
    "order/two.ts#global.Two.go",
    "order/one.ts#global.One.go",
    "order/two.ts#global.Two.still",
    "order/two.ts#global.Two.still",
    null,
    "beside-a/local.d.ts#local",
    "beside-b/local.d.ts#local",
  ]);
  assert.deepEqual(shared.rows, alone.rows);
  assert.deepEqual(shared.kits, ["library", "unresolved"]);
  assert.deepEqual(shared.versions, ["1.0.0", "2.0.0"]);
  assert.deepEqual(shared.named, Array(3).fill(["1.0.0", "2.0.0"]));
  assert.deepEqual(shared.trims, ["unresolved", "library"]);
  assert.deepEqual(shared.packages, alone.packages);
  assert.notEqual(shared.packages[0], shared.packages[1]);
  // Put together whatever `paths` and type packages they have: that each has
  // its own answers then rests on asking for them.
  sharingTesting.withoutGuess = true;
  try {
    const without = await analysed(alikeProjects(false));
    for (const name of ["rows", "targets", "named", "versions", "kits"])
      assert.deepEqual(without[name], shared[name], name);
  } finally {
    sharingTesting.withoutGuess = false;
  }
  // A file only the compiler's later syntax phase refuses is found once the
  // program is built: the projects are then analysed each in its own.
  const refused = { "two/typed.js": "export const n: number = 1;\n" };
  const [first, second] = [
    await analysed({ ...alikeProjects(true), ...refused }),
    await analysed({ ...alikeProjects(false), ...refused }),
  ];
  assert.deepEqual(second.failed, ["two/typed.js"]);
  assert.deepEqual(second.rows, first.rows);
  // A file two programs use reaches the second as it was bound: where
  // declarations of a `Kind.A` conflict in the first, its checker makes its
  // own merged enum the member's. Also of an enum that only `export =` of its
  // module gives out.
  const settings = (options) =>
    JSON.stringify({
      compilerOptions: { types: [], lib: ["es5"], ...options },
    });
  const use = (first, kind) => `/// <reference path="../a/a.d.ts" />
${first}
interface X { run(): string }
interface Y { run(): number }
declare function choose(kind: ${kind}): X;
declare function choose(kind: unknown): Y;
function mode() { return ${kind}.A; }
export const val = choose(mode()).run();
`;
  const script = {
    "a/a.d.ts": "declare enum Kind { A = 0, B = 1 }\n",
    "a/b.d.ts": "declare enum Kind { A = 0, C = 2 }\n",
    "b/use.ts": use("", "Kind"),
  };
  const foo = 'import Foo = require("x");';
  const exported = {
    "a/a.d.ts": `declare module "x" {
  function Foo(): void;
  namespace Foo { enum Kind { A = 0, B = 1 } }
  export = Foo;
}
`,
    "a/b.d.ts": `${foo}\ndeclare module "x" { enum Kind { A = 0, C = 2 } }\n`,
    "b/use.ts": use(foo, "Foo.Kind"),
  };
  for (const [a, b, files] of [
    [{ strict: true }, { strict: true }, script],
    [{ strict: true }, { strict: false }, script],
    [{ baseUrl: "." }, { baseUrl: "." }, exported],
  ])
    await project(
      {
        "a/tsconfig.json": settings(a),
        "b/tsconfig.json": settings(b),
        ...files,
      },
      (graph) =>
        assert.match(
          graph.target(graph.link("b/use.ts", "run", "calls")) ?? "",
          /X\.run$/,
          files["a/b.d.ts"],
        ),
    );
  // An interface is created with the ones it extends. Where only one of two
  // projects in a program has it, that changes nothing for the other.
  const still = (name, base = "", from = "") =>
    `${from}export interface ${name}${base} { still(): void }\n`;
  const extending = (name, base, file) =>
    still(
      name,
      ` extends ${base}`,
      `import type { ${base} } from "${file}";\n`,
    );
  const either = (
    inside = "",
    after = "",
  ) => `import type { B } from "../types/z";
import type { C } from "../types/m";
declare function given<T>(take: (value: T) => void): T;
type Each<T> = T extends unknown ? (value: T) => void : never;
declare const either: Each<B | C>;
export function run(): void { ${inside}given(either).still(); }
${after}`;
  const programs = statistics.programs;
  await project(
    {
      "types/z.ts": still("B"),
      "types/m.ts": still("C"),
      "types/a.ts": extending("A", "B", "./z"),
      "a/tsconfig.json": settings({}),
      "a/use.ts": 'import "../types/a";\nimport "../types/m";\n',
      "b/tsconfig.json": settings({}),
      "b/use.ts": either(),
    },
    async (graph) => {
      // One to look what can be shared, and one for all.
      assert.equal(statistics.programs - programs, 2);
      const chosen = () =>
        graph.target(graph.link("b/use.ts", "still", "calls"));
      assert.equal(chosen(), "types/z.ts#B.still");
      const edits = [either("", "// edit\n"), either("void 0; ")];
      for (const text of [...edits, undefined, ...edits]) {
        const { scoped } = statistics;
        if (text) await graph.write("b/use.ts", text);
        else {
          await graph.write("types/b.ts", extending("More", "C", "./m"));
          await graph.write("a/z.ts", 'import "../types/b";\n');
        }
        await graph.reindex();
        assert.equal(statistics.scoped - scoped, text ? 1 : 0);
        assert.equal(chosen(), "types/z.ts#B.still");
      }
    },
  );
  // Projects that differ in options no parse depends on share their files.
  for (const [options, parses] of [
    [{ target: "esnext" }, 2],
    [{ target: "esnext", jsx: "react-jsx" }, 3],
    [{ target: "es5" }, 3],
  ]) {
    const before = statistics.parses;
    await project(
      {
        "a/tsconfig.json": settings({ target: "es2020", jsx: "preserve" }),
        "a/model.ts": "export function go(): void {}\n",
        "b/tsconfig.json": settings(options),
        "b/use.ts": 'import { go } from "../a/model";\ngo();\n',
      },
      (graph) =>
        assert.equal(
          graph.target(graph.link("b/use.ts", "go", "calls")),
          "a/model.ts#go",
        ),
    );
    assert.equal(statistics.parses - before, parses, JSON.stringify(options));
  }
  // Nor is a name of such a file led twice.
  const led = graphWork.counts["typescript.namesLed"] ?? 0;
  await project(
    {
      "package.json": '{"workspaces":["a"]}',
      "a/package.json": '{"name":"a"}',
      "a/tsconfig.json": settings({}),
      "a/model.ts": 'export { go } from "./go";\n',
      "a/go.ts": "export function go(): void {}\n",
      "b/tsconfig.json": settings({ strict: true }),
      "b/use.ts": 'import { go } from "../a/model";\ngo();\n',
    },
    (graph) =>
      assert.equal(
        graph.target(graph.link("b/use.ts", "go", "calls")),
        "a/go.ts#go",
      ),
  );
  assert.equal(graphWork.counts["typescript.namesLed"] - led, 2);
  // A file both load names a type package that is another one for each,
  // whichever of the two comes first. Configs that say nothing the compiler
  // knows are only their own projects' fault.
  const found = (version) => ({
    "package.json": JSON.stringify({
      name: "@types/env",
      version,
      types: "index.d.ts",
    }),
    "index.d.ts":
      "interface Env { one(): void }\ndeclare function env(): Env;\n",
  });
  const under = (folder, files) =>
    Object.fromEntries(
      Object.entries(files).map(([name, text]) => [`${folder}/${name}`, text]),
    );
  for (const [name, withoutGuess] of [
    ["a", false],
    ["z", false],
    ["a", true],
    ["z", true],
  ]) {
    sharingTesting.withoutGuess = withoutGuess;
    const leads = settings({ paths: { "lib/*": ["../b/*"] } });
    try {
      await project(
        {
          ...under("node_modules/@types/env", found("1.0.0")),
          ...under("b/node_modules/@types/env", found("2.0.0")),
          [`${name}/tsconfig.json`]: leads,
          [`${name}/use.ts`]:
            'import { made } from "lib/common";\nmade.one();\n',
          "b/tsconfig.json": leads,
          "b/common.ts":
            '/// <reference types="env" />\nexport const made = env();\nmade.one();\n',
          "c/tsconfig.json": settings({ paths: { foo: "./foo" } }),
          "c/use.ts": "export const c = 1;\n",
          ...Object.assign(
            {},
            ...[
              { paths: { foo: [["./foo"]] } },
              { paths: { foo: [1] } },
              { paths: { foo: [{}] } },
              { types: [1] },
              { typeRoots: [1] },
              { lib: 1, target: {} },
            ].map((options, at) =>
              under(`odd-${at}`, {
                "tsconfig.json": settings(options),
                "use.ts": "export const c = 1;\n",
              }),
            ),
          ),
        },
        (graph, report) => {
          assert.deepEqual(
            report.failed.filter((path) => !path.startsWith("odd-")),
            [],
          );
          assert.deepEqual(
            [`${name}/use.ts`, "b/common.ts"].map(
              (file) =>
                graph.links(file, "one", "calls")[0].libraries[0].version,
            ),
            ["1.0.0", "2.0.0"],
            `${name}, ${withoutGuess ? "without" : "with"} the guess`,
          );
        },
      );
    } finally {
      sharingTesting.withoutGuess = false;
    }
  }
  // Two that write to places of their own and only load a file that imports
  // its own package: that leads both to one place, so they are one program.
  const loading = (name) => ({
    [`${name}/tsconfig.json`]: settings({
      module: "nodenext",
      outDir: `../written/${name}`,
    }),
    [`${name}/use.ts`]:
      'import { self, inner } from "../kit/src/use.js";\nself();\ninner();\n',
  });
  const inOneProgram = statistics.programs;
  await project(
    {
      "kit/package.json": JSON.stringify({
        name: "kit",
        type: "module",
        exports: { ".": "./src/index.ts" },
        imports: { "#own": "./src/index.ts" },
      }),
      "kit/src/index.ts": "export function self(): void {}\n",
      "kit/src/use.ts":
        'export { self } from "kit";\nexport { self as inner } from "#own";\n',
      "kit/tsconfig.json": settings({ module: "nodenext", target: "es2019" }),
      ...loading("a"),
      ...loading("b"),
    },
    (graph) =>
      assert.deepEqual(
        ["a", "b"].flatMap((name) =>
          ["self", "inner"].map((call) =>
            graph.target(graph.link(`${name}/use.ts`, call, "calls")),
          ),
        ),
        Array(4).fill("kit/src/index.ts#self"),
      ),
  );
  assert.equal(statistics.programs - inOneProgram, 2);
  // Files that declare different things have no order between them.
  const declaring = (name) =>
    `export {};\ndeclare global { interface ${name} { of${name}(): void } }\n`;
  const reading = (name, first, second) => ({
    [`${name}/tsconfig.json`]: settings({}),
    [`${name}/use.ts`]: `import "../adds/${first}";\nimport "../adds/${second}";\ndeclare const one: One, two: Two;\none.ofOne();\ntwo.ofTwo();\n`,
  });
  const inOrder = statistics.programs;
  await project(
    {
      "adds/one.ts": declaring("One"),
      "adds/two.ts": declaring("Two"),
      ...reading("a", "one", "two"),
      ...reading("b", "two", "one"),
    },
    (graph) =>
      assert.deepEqual(
        ["a", "b"].flatMap((name) =>
          ["ofOne", "ofTwo"].map((call) =>
            graph.target(graph.link(`${name}/use.ts`, call, "calls")),
          ),
        ),
        Array(2)
          .fill([
            "adds/one.ts#global.One.ofOne",
            "adds/two.ts#global.Two.ofTwo",
          ])
          .flat(),
      ),
  );
  assert.equal(statistics.programs - inOrder, 2);
  // But for patterns that one name matches: the first one loaded is taken.
  const styles = (name, first, second) => ({
    [`${name}/tsconfig.json`]: settings({}),
    [`${name}/use.ts`]: `import "../styles/${first}";\nimport "../styles/${second}";\nimport { styled } from "./x.module.css";\nstyled();\n`,
  });
  await project(
    {
      "styles/all.d.ts":
        'declare module "*.css" { export function styled(): void }\n',
      "styles/some.d.ts":
        'declare module "*.module.css" { export function styled(): void }\n',
      ...styles("a", "all", "some"),
      ...styles("b", "some", "all"),
    },
    (graph) =>
      assert.deepEqual(
        ["a", "b"].map(
          (name) =>
            graph
              .target(graph.link(`${name}/use.ts`, "styled", "calls"))
              .split("#")[0],
        ),
        ["styles/all.d.ts", "styles/some.d.ts"],
      ),
  );
  // One file by two ways: the project's own output settings lead a name to
  // it, or what is known of an entry not built, which the link says. In
  // either order each project keeps what is said of its own.
  for (const build of ["kit/tsconfig.json", "kit/src/tsconfig.json"]) {
    const up = build === "kit/tsconfig.json" ? "." : "..";
    await project(
      {
        "kit/package.json": JSON.stringify({
          name: "kit",
          type: "module",
          exports: { ".": "./dist/index.js" },
        }),
        [build]: JSON.stringify({
          compilerOptions: {
            module: "nodenext",
            types: [],
            lib: ["es5"],
            rootDir: `${up}/src`,
            outDir: `${up}/dist`,
            declaration: true,
          },
          include: [`${up}/src`],
        }),
        "kit/test/tsconfig.json": JSON.stringify({
          compilerOptions: {
            module: "nodenext",
            types: [],
            lib: ["es5"],
            noEmit: true,
          },
          include: ["."],
        }),
        "kit/src/index.ts": "export function self(): void {}\n",
        "kit/src/use.ts":
          'import { self } from "kit";\nexport function go(): void {\n  self();\n}\n',
        "kit/test/t.ts":
          'import { self } from "kit";\nimport { go } from "../src/use.js";\nself();\ngo();\n',
      },
      (graph) => {
        const calls = ["kit/src/use.ts", "kit/test/t.ts"].map((file) =>
          graph.link(file, "self", "calls"),
        );
        assert.deepEqual(
          calls.map((call) => [graph.target(call), call.data.assumes]),
          [
            ["kit/src/index.ts#self", undefined],
            ["kit/src/index.ts#self", ["ts-unbuilt-entry-is-compiler-emit"]],
          ],
          build,
        );
      },
    );
  }
  // An installed folder without a package.json belongs to the checkout's
  // package: its output leads each project to its own source.
  const from = (root) => ({
    "tsconfig.json": settings({
      module: "nodenext",
      outDir: "../out",
      rootDir: `../${root}`,
    }),
    "use.ts": 'import { x } from "gen";\nx();\n',
  });
  await project(
    {
      "package.json": JSON.stringify({
        name: "root",
        exports: { "./x": "./out/x.js" },
      }),
      "node_modules/gen/index.d.ts": 'export { x } from "root/x";\n',
      "srca/x.ts": "export function x(): void {}\n",
      "srcb/x.ts": "export function x(): void {}\n",
      ...under("p", from("srca")),
      ...under("q", from("srcb")),
    },
    (graph) =>
      assert.deepEqual(
        ["p", "q"].map((name) =>
          graph.target(graph.link(`${name}/use.ts`, "x", "calls")),
        ),
        ["srca/x.ts#x", "srcb/x.ts#x"],
      ),
  );
});

test("unreadable sources are reported failed and never cleaned by analysis", async () => {
  await project(
    {
      "ok.ts": "export const ok = 1;\n",
      "bad.ts": Buffer.from([0x65, 0xff, 0x0a]),
    },
    async (graph, report) => {
      assert.deepEqual(report.analysisErrors, []);
      assert.deepEqual(report.failed, ["bad.ts"]);
      assert.equal(
        graphStore.getFile(graph.store, "ok.ts").result.status,
        "clean",
      );
    },
  );
});

test("a broken workspace root fails only root-package files; members stay analysed without guessed links", async () => {
  await project(
    twoPackages({
      "package.json": "{ broken",
      "root.ts": "export const r = 1;\n",
    }),
    async (graph, report) => {
      assert.deepEqual(report.analysisErrors, []);
      assert.deepEqual(report.failed, ["root.ts"]);
      assert.equal(
        graph.target(graph.link("packages/b/src/use.ts", "local", "calls")),
        "packages/b/src/index.ts#local",
      );
      // The workspace list is unknown, so @w/a is not linked rather than guessed.
      const cross = graph.link("packages/b/src/use.ts", '"@w/a"');
      assert.equal(cross.resolution, "unresolved");
      assert.equal(cross.data.reason, "workspace-manifest-unreadable");
    },
  );
});

test("the nearest containing config owns a file: root depth is zero", async () => {
  await project(
    {
      "tsconfig.json": JSON.stringify({
        compilerOptions: { baseUrl: ".", paths: { "@api": ["root.ts"] } },
      }),
      "root.ts": "export function api() {}\n",
      "z/tsconfig.json": JSON.stringify({
        compilerOptions: { baseUrl: ".", paths: { "@api": ["local.ts"] } },
      }),
      "z/local.ts": "export function api() {}\n",
      "z/use.ts": 'import { api } from "@api";\napi();\n',
    },
    async (graph, report) => {
      clean(report);
      assert.equal(
        graphStore.getFile(graph.store, "z/use.ts").result.data.project,
        "z/tsconfig.json",
      );
      assert.equal(
        graph.target(graph.link("z/use.ts", "api", "calls")),
        "z/local.ts#api",
      );
    },
  );
});

const sharedLayout = (app) => ({
  [`packages/${app}/tsconfig.json`]: JSON.stringify({
    include: ["src", "../shared/src"],
    compilerOptions: { baseUrl: ".", paths: { "@lib/*": ["lib/*"] } },
  }),
  [`packages/${app}/lib/util.ts`]: "export function helper() {}\n",
  [`packages/${app}/src/a.ts`]: "export const a = 1;\n",
  "packages/shared/tsconfig.json": JSON.stringify({
    include: ["src", "lib"],
    compilerOptions: { baseUrl: ".", paths: { "@lib/*": ["lib/*"] } },
  }),
  "packages/shared/lib/util.ts": "export function helper() {}\n",
  "packages/shared/src/s.ts":
    "import { helper } from '@lib/util';\nhelper();\n",
});
for (const app of ["app", "zapp"])
  test(`a config whose directory contains the file outranks one that includes it from elsewhere (${app})`, async () => {
    await project(sharedLayout(app), async (graph, report) => {
      clean(report);
      assert.equal(
        graphStore.getFile(graph.store, "packages/shared/src/s.ts").result.data
          .project,
        "packages/shared/tsconfig.json",
      );
      assert.equal(
        graph.target(graph.link("packages/shared/src/s.ts", "helper", "calls")),
        "packages/shared/lib/util.ts#helper",
      );
    });
  });

test("equally ranked configs with different settings give candidates or unresolved, never a pick", async () => {
  await project(
    {
      "pkg/tsconfig.a.json": JSON.stringify({
        include: ["src"],
        compilerOptions: {
          baseUrl: ".",
          paths: { "@x": ["one.ts"], "@y": ["one.ts"] },
        },
      }),
      "pkg/tsconfig.b.json": JSON.stringify({
        include: ["src"],
        compilerOptions: { baseUrl: ".", paths: { "@x": ["two.ts"] } },
      }),
      "pkg/one.ts": "export function x() {}\nexport function y() {}\n",
      "pkg/two.ts": "export function x() {}\n",
      "pkg/src/use.ts": [
        'import { x } from "@x";',
        'import { y } from "@y";',
        'import { same } from "./same";',
        "x(); y(); same();",
        "",
      ].join("\n"),
      "pkg/src/same.ts": "export function same() {}\n",
    },
    async (graph, report) => {
      assert.deepEqual(report.analysisErrors, []);
      const file = graphStore.getFile(graph.store, "pkg/src/use.ts").result;
      assert.deepEqual(file.data.projects, [
        "pkg/tsconfig.a.json",
        "pkg/tsconfig.b.json",
      ]);
      // Differs between the configs and both are complete: candidates.
      const x = graph.link("pkg/src/use.ts", "x", "calls");
      assert.deepEqual(graph.candidates(x), ["pkg/one.ts#x", "pkg/two.ts#x"]);
      // Resolves under one config only: unresolved, targets kept.
      const y = graph.link("pkg/src/use.ts", "y", "calls");
      assert.equal(y.resolution, "unresolved");
      assert.equal(y.data.reason, "ambiguous-project");
      assert.deepEqual(
        y.data.targets.map((t) => t.file),
        ["pkg/one.ts"],
      );
      // The same under both: definite.
      assert.equal(
        graph.target(graph.link("pkg/src/use.ts", "same", "calls")),
        "pkg/src/same.ts#same",
      );
    },
  );
});

test("the nearest package manifest governs a file", async () => {
  await project(
    {
      "package.json": "{ broken",
      "root.ts": "export const r = 1;\n",
      "z/package.json": JSON.stringify({ name: "z" }),
      "z/a.ts": "export const a = 1;\n",
    },
    async (graph, report) => {
      assert.deepEqual(report.failed, ["root.ts"]);
      assert.equal(
        graphStore.getFile(graph.store, "z/a.ts").result.status,
        "clean",
      );
    },
  );
});

for (const [label, text] of [
  ["an array", "[1, 2]"],
  ["an empty array", "[]"],
  ["null", "null"],
  ["a number", "7"],
  ["a string", '"x"'],
])
  test(`a config extending a base whose root is ${label} fails its files`, async () => {
    await project(
      {
        "tsconfig.json": JSON.stringify({ extends: "./tsconfig.mid.json" }),
        "tsconfig.mid.json": JSON.stringify({
          extends: "./tsconfig.base.json",
        }),
        "tsconfig.base.json": text,
        "a.ts": "export const a = 1;\n",
      },
      async (graph, report) => {
        assert.deepEqual(report.failed, ["a.ts"]);
        assert.match(
          graphStore.getFile(graph.store, "a.ts").result.diagnostics[0].message,
          /extends tsconfig\.base\.json, which is unreadable: not an object/,
        );
      },
    );
  });

test("a candidate set never omits a possible target outside the project", async () => {
  await project(
    {
      "u.ts": [
        "export class Foo { toString() { return 'f'; } }",
        "export class Bar { toString() { return 'b'; } }",
        "export function f(x: Foo | Bar | Date) { return x.toString(); }",
        "export function g(x: Foo | Bar) { return x.toString(); }",
        "",
      ].join("\n"),
    },
    async (graph) => {
      const [withDate, inside] = graph
        .links("u.ts", "toString", "calls")
        .sort((a, b) => a.range.start - b.range.start);
      assert.equal(withDate.resolution, "resolved");
      assert.deepEqual(graph.candidates(withDate), [
        "u.ts#Bar.toString",
        "u.ts#Foo.toString",
      ]);
      assert.equal(withDate.libraries[0].symbol, "Date.prototype.toString");
      assert.deepEqual(graph.candidates(inside), [
        "u.ts#Bar.toString",
        "u.ts#Foo.toString",
      ]);
    },
  );
});
