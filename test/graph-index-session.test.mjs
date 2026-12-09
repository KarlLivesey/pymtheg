// SPDX-License-Identifier: MIT
// C-45: an index session keeps the language modules and each module's proved
// state between runs of one process. A module's kept value is returned only
// under the key it was kept with, and everything kept is dropped when the
// store's completion record is not the one the session's last completed run
// wrote, when the configuration (a module version) changes, or when a run
// does not complete. Every store equals a cold index row for row.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { executeGraph } from "../dist/graph/commands.js";
import {
  abandonRun,
  beginSessionRun,
  completeRun,
  confirmRun,
  discoverLanguages,
  dropSession,
  indexProject,
  indexSession,
  runKept,
  languageRegistry,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import { compareRows, storeRows } from "../scripts/reindex/dump.mjs";
import { tableModule } from "./fixtures/graph-session/table-module.mjs";
import * as graphStore from "../dist/graph/store.js";
import { graphWork } from "../dist/graph/work.js";
import { liveChildGroups } from "../dist/backends/child-groups.js";
import { parseRust } from "../dist/graph/languages/rust/parse.js";
import { labelPositions } from "../dist/graph/languages/rust/positions.js";
import { until } from "./until.mjs";
import { registrySource } from "./graph-rust-macro-lock.mjs";
import { statistics } from "../dist/graph/languages/typescript/index.js";
import ts from "typescript";
import v8 from "node:v8";

/** The compiler's parsed file objects, to count the live ones. */
const SourceFile = Object.getPrototypeOf(
  ts.createSourceFile("count.ts", "", ts.ScriptTarget.Latest),
).constructor;

const graphAt = (root) => join(root, ".pymtheg/rebuildable/graph.sqlite");
function tree(files) {
  const base = mkdtempSync(join(tmpdir(), "c45-session-"));
  const root = join(base, "tree");
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  for (const [path, text] of Object.entries(files)) write(path, text);
  return { base, root, write };
}
/** Rows of the store against a cold index of the same tree, same project id. */
async function differencesFromCold(base, root, registry, options = {}) {
  const rows = storeRows(graphAt(root));
  const path = join(base, `cold-${Math.random().toString(36).slice(2)}.sqlite`);
  const cold = openSqliteGraphStore(path, rows.project[0]);
  try {
    await indexProject(root, registry, graphStore.graphStorage(cold), {
      excludeDirectories: [".pymtheg"],
      ...options,
    });
  } finally {
    graphStore.close(cold);
  }
  return compareRows(rows, storeRows(path));
}
const index = (root, session) =>
  executeGraph({ command: "index", root }, { session });

test("seeded edits through one production session each equal a cold index", async (t) => {
  const production = await discoverLanguages();
  // Every Rust analysis also checks that setup reads only the surface
  // (setup-surface.ts); a difference fails it, and the sync with it.
  process.env.PYMTHEG_RUST_SETUP_CHECK = "1";
  t.after(() => delete process.env.PYMTHEG_RUST_SETUP_CHECK);
  // The guard compares the module-level tables it knows of: every one the
  // Rust module keeps (a module-level `let`, or a Map or Set filled later)
  // is registered with it (owned-caches.ts), or named here as no resolver
  // state.
  const notResolverState = new Set([
    "parse.sharedHelper",
    "parse.pending",
    "dependency-facts.loading",
    "dependency-facts.helper",
    "dependency-facts.pending",
    "std-macro-facts.memo",
    "index.current",
    "resident-process.kept",
    "toolchain-route.controls",
    "owned-caches.registered",
    "owned-caches.tables",
  ]);
  const rustSources = new URL("../src/graph/languages/rust/", import.meta.url);
  const unregistered = [];
  for (const name of readdirSync(rustSources).filter((n) =>
    n.endsWith(".ts"),
  )) {
    const text = readFileSync(new URL(name, rustSources), "utf8");
    const stem = name.slice(0, -3);
    const kept = [...text.matchAll(/^(?:export )?let (\w+)/gm)].map(
      (m) => m[1],
    );
    for (const [, table] of text.matchAll(
      /^(?:export )?const (\w+)(?::[^=]+)? = new (?:Map|Set|WeakMap)\b/gm,
    ))
      if (new RegExp(`\\b${table}\\.(?:set|add|delete|clear)\\(`).test(text))
        kept.push(table);
    for (const table of kept)
      if (
        !notResolverState.has(`${stem}.${table}`) &&
        !new RegExp(`moduleTable\\(\\s*"${stem}\\.${table}"`).test(text)
      )
        unregistered.push(`${stem}.${table}`);
  }
  assert.deepEqual(unregistered, []);
  const { base, root, write } = tree({
    "package.json": JSON.stringify({ name: "fixture", private: true }),
    "tsconfig.json": JSON.stringify({
      compilerOptions: { strict: true },
      include: ["src"],
    }),
    "src/a.ts": "export function a(): number {\n  return 1;\n}\n",
    "src/b.ts": 'import { a } from "./a";\n\nexport const b = a() + 1;\n',
    // Outside the tsconfig: an inferred program (import scans) and a JS
    // file whose local `require` is renamed for the compiler.
    "loose/l.ts": 'import { m } from "./m";\n\nexport const l = m + 1;\n',
    "loose/m.ts": "export const m = 1;\n",
    "loose/r.js": 'export function r(require) {\n  return require("./x");\n}\n',
    "go.mod": "module example.com/m\n\ngo 1.22\n",
    "p/p.go": "package p\n\nfunc P() int { return 1 }\n",
    "q/q.go":
      'package q\n\nimport "example.com/m/p"\n\nfunc Q() int { return p.P() }\n',
    "Cargo.toml":
      '[package]\nname = "fixture"\nversion = "0.1.0"\nedition = "2021"\n',
    "src/lib.rs":
      "pub mod m;\npub mod n;\npub fn a() -> u32 {\n    m::b()\n}\n",
    "src/m.rs": "pub fn b() -> u32 {\n    1\n}\nfn e() -> u32 {\n    2\n}\n",
    "src/n.rs": "pub fn n() -> u32 {\n    4\n}\n",
  });
  try {
    // A session that may keep a program, as the sync child process's: the
    // Rust analysis keeps its process and every file's facts (resident.ts).
    const session = indexSession({ programBytes: 1024 * 1024 });
    // A third element: the edit's model reuses the last scoped model's
    // memo for both the loose import scans and the JS rename, and its
    // programs take files from the parses the last scoped run kept.
    const edits = [
      ["src/a.ts", "export function a(): number {\n  return 2;\n}\n"],
      [
        "src/a.ts",
        "export function a(): number {\n  void 1;\n  return 2;\n}\n",
      ],
      [
        "src/a.ts",
        "export function a(): number {\n  void 2;\n  return 2;\n}\n",
        true,
      ],
      [
        "src/a.ts",
        "export function a(): number {\n  return 2;\n}\nexport const c = 3;\n",
      ],
      ["p/p.go", "package p\n\nfunc P() int { return 2 }\n"],
      ["p/p.go", "package p\n\nfunc P() int { return 2 }\n\nfunc R() {}\n"],
      [
        "src/b.ts",
        'import { a, c } from "./a";\n\nexport const b = a() + c;\n',
      ],
      // A file whose links target another file whose symbols go in the same
      // run: the target fails to parse, is renamed away, then comes back.
      [
        [
          [
            "src/b.ts",
            'import { a, c } from "./a";\n\nexport const b = a() * c;\n',
          ],
          ["src/a.ts", "export function a(: number {\n"],
        ],
      ],
      [
        [
          [
            "src/b.ts",
            'import { a, c } from "./a";\n\nexport const b = a() - c;\n',
          ],
          ["src/a.ts", null],
          [
            "src/a2.ts",
            "export function a(): number {\n  return 2;\n}\nexport const c = 3;\n",
          ],
        ],
      ],
      [
        [
          ["src/a2.ts", null],
          [
            "src/a.ts",
            "export function a(): number {\n  return 2;\n}\nexport const c = 3;\n",
          ],
        ],
      ],
      // Each adds or removes a call: an analysis in scope, not moved facts.
      [
        "src/lib.rs",
        "pub mod m;\npub mod n;\npub fn a() -> u32 {\n    m::b() + m::b()\n}\n",
      ],
      [
        "src/m.rs",
        "pub fn b() -> u32 {\n    e()\n}\nfn e() -> u32 {\n    2\n}\n",
      ],
      // Facts that only move (moved-facts.ts): the kept process is carried.
      [
        "src/m.rs",
        "pub fn b() -> u32 {\n    e()\n}\nfn e() -> u32 {\n    5\n}\n",
      ],
      [
        "src/lib.rs",
        "pub mod m;\npub mod n;\npub fn a() -> u32 {\n    m::b()\n}\n",
      ],
      [
        "src/m.rs",
        "pub fn b() -> u32 {\n    e()\n}\nfn e() -> u32 {\n    5\n}\npub fn c() -> u32 {\n    3\n}\n",
      ],
    ];
    assert.equal((await index(root, session)).sync.complete, true);
    // Rust facts the kept process supplied, edit by edit.
    const kept = [];
    const rustFacts = () =>
      graphWork.counts["analyze.rust.residentFactsKept"] ?? 0;
    // And whether its kept resolver setup stood for the edit's (step 3).
    const reusedSetup = [];
    const setups = () => graphWork.counts["analyze.rust.keptSetupReused"] ?? 0;
    for (const [path, text, memoHits] of edits) {
      const before = rustFacts();
      const setupsBefore = setups();
      // A step writes one file, or several (null: removed) in one run.
      for (const [name, body] of Array.isArray(path) ? path : [[path, text]])
        if (body === null) rmSync(join(root, name));
        else write(name, body);
      const { renames, scans } = statistics.modelMemo;
      const keptParses = statistics.keptParses;
      assert.equal((await index(root, session)).sync.complete, true);
      if (String(path).endsWith(".rs")) {
        kept.push(rustFacts() - before);
        reusedSetup.push(setups() - setupsBefore);
      }
      if (memoHits) {
        assert.ok(statistics.modelMemo.scans > scans, `scans after ${path}`);
        assert.ok(statistics.modelMemo.renames > renames, `renames, ${path}`);
        assert.ok(statistics.keptParses > keptParses, `parses, ${path}`);
      }
      assert.deepEqual(
        await differencesFromCold(base, root, production),
        [],
        `after editing ${path}`,
      );
    }
    // The first scoped edit reads every Rust file and keeps their facts; each
    // later one reads only what changed since (the edited file, and the one
    // the previous run wrote), so the unedited src/n.rs is kept.
    assert.deepEqual(kept, [0, 1, 0, 1, 1]);
    // The first scoped edit makes the setup; an edit that keeps every
    // edited file's surface reuses it (a fresh setup is compared under the
    // test suite: setup-surface.ts); one that adds an item makes it anew.
    assert.deepEqual(reusedSetup, [0, 1, 0, 1, 0]);
    // Which locked sources Cargo's cache holds is part of the Cargo
    // resolution: a dependency's source arriving (`cargo fetch` in another
    // terminal, while this index does not fetch) or leaving, or a lock
    // change, analyses everything again and the setup is made anew; each
    // run equals a cold index, and the next body edit reuses the setup.
    const { pin } = await registrySource(t, [
      [
        "dep",
        "1.0.0",
        {
          "Cargo.toml":
            '[package]\nname = "dep"\nversion = "1.0.0"\nedition = "2021"\n',
          "src/lib.rs":
            "#[macro_export]\nmacro_rules! dep_macro {\n    () => {};\n}\n",
        },
      ],
    ]);
    const registry = join(process.env.CARGO_HOME, "registry");
    const cache = (present) =>
      present
        ? renameSync(`${registry}.away`, registry)
        : renameSync(registry, `${registry}.away`);
    const lock = pin(
      'version = 4\n\n[[package]]\nname="fixture"\nversion="0.1.0"\ndependencies = ["dep"]\n\n[[package]]\nname="dep"\nversion="1.0.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n',
    );
    const offline = { fetchDependencies: false };
    const indexOffline = (session) =>
      executeGraph(
        { command: "index", root, dependencyAnswers: { rust: "no" } },
        { session },
      );
    const body = (calls) =>
      `pub fn b() -> u32 {\n    ${Array(calls).fill("e()").join(" + ")}\n}\nfn e() -> u32 {\n    5\n}\n`;
    const steps = [
      // A context change: a full pass, then the first scoped edit's setup.
      [
        () => cache(false),
        {
          "Cargo.toml":
            '[package]\nname = "fixture"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\ndep = "1.0.0"\n',
          "Cargo.lock": lock,
          "src/lib.rs":
            "#[macro_use]\nextern crate dep;\npub mod m;\npub mod n;\n#[derive(Debug)]\npub struct S;\npub fn a() -> u32 {\n    m::b()\n}\n",
        },
      ],
      [() => {}, { "src/m.rs": body(1) }],
      [() => cache(true), { "src/m.rs": body(2) }],
      [() => {}, { "src/m.rs": body(3) }],
      [() => {}, { "src/m.rs": body(4) }],
      [() => cache(false), { "src/m.rs": body(5) }],
      [() => {}, { "src/m.rs": body(6) }],
      [() => {}, { "Cargo.lock": `${lock}\n`, "src/m.rs": body(7) }],
      [() => {}, { "src/m.rs": body(8) }],
    ];
    const cacheSetups = [];
    for (const [change, files] of steps) {
      const setupsBefore = setups();
      change();
      for (const [name, text] of Object.entries(files)) write(name, text);
      const run = await indexOffline(session);
      assert.equal(run.sync.complete, true, JSON.stringify(files));
      cacheSetups.push(setups() - setupsBefore);
      assert.deepEqual(
        await differencesFromCold(base, root, production, offline),
        [],
        `after ${Object.keys(files)}`,
      );
    }
    assert.deepEqual(cacheSetups, [0, 0, 0, 0, 1, 0, 0, 0, 0]);
    // Positions as labels (positions.ts) do not move when the text does.
    for (const path of ["src/lib.rs", "src/m.rs", "src/n.rs"]) {
      const text = readFileSync(join(root, path), "utf8");
      const label = async (source) => {
        const labels = labelPositions(await parseRust({ path, text: source }));
        // Labelled, not the raw-offset fallback, which would also compare equal.
        assert.ok(labels, path);
        return JSON.stringify(labels.result);
      };
      assert.equal(await label(`   ${text}`), await label(text), path);
    }
    // The kept process is a recorded child process group (C-54), so a
    // cancel or this process's exit kills it; it is forgotten once ended.
    assert.equal(liveChildGroups().length, 1);
    dropSession(session);
    await until(() => liveChildGroups().length === 0);
    // Above its bound the session keeps nothing, and the edit equals cold.
    const bounded = indexSession({ programBytes: 1 });
    const over = () => graphWork.counts["analyze.rust.residentOverBound"] ?? 0;
    assert.equal((await indexOffline(bounded)).sync.complete, true);
    const before = over();
    write("src/m.rs", body(9));
    assert.equal((await indexOffline(bounded)).sync.complete, true);
    assert.equal(over() - before, 1);
    assert.deepEqual(
      await differencesFromCold(base, root, production, offline),
      [],
    );
    dropSession(bounded);
    // Nothing a session keeps holds a program of a project, the library
    // files among them (C-40): not after a completed sync, where libraries
    // whose declarations of one namespace conflict get the checker's merged
    // symbol attached; not after a sync cancelled before its analysis began;
    // and not once the session is dropped. Counted live (the count collects).
    const live = async (name) => {
      await new Promise((resolve) => setImmediate(resolve));
      return v8
        .queryObjects(SourceFile, { format: "summary" })
        .filter((summary) => summary.includes(name)).length;
    };
    const wasm = tree({
      "tsconfig.json": JSON.stringify({
        compilerOptions: { strict: true, lib: ["esnext", "dom", "webworker"] },
      }),
      "w.ts":
        "export const valid = WebAssembly.validate(new ArrayBuffer(8));\n",
    });
    // An edit's scoped analysis reads the stored record of a file that
    // imports a failed one; the sync is cancelled at that read.
    const cancelled = tree({
      "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true } }),
      "owner.ts": 'import { ok } from "./broken";\n\nexport const o = ok;\n',
      "broken.ts": "export function ok(: void {\n",
      "third.ts": "export const t = 1;\n",
    });
    try {
      const last = indexSession();
      assert.equal((await index(wasm.root, last)).sync.complete, true);
      assert.equal(await live("/w.ts"), 0);
      dropSession(last);
      assert.equal(await live("/w.ts"), 0);
      const session = indexSession();
      assert.equal((await index(cancelled.root, session)).sync.complete, true);
      cancelled.write("third.ts", "export const t = 2;\n");
      const controller = new AbortController();
      let analyzing = false;
      await assert.rejects(
        executeGraph(
          { command: "index", root: cancelled.root },
          {
            session,
            signal: controller.signal,
            progress: (progress) => {
              if (progress.phase === "analyze") analyzing = true;
            },
            onModuleCall: (inside) => {
              if (analyzing && inside === "awaiting") controller.abort();
            },
          },
        ),
      );
      assert.ok(analyzing);
      assert.equal(await live("lib.dom.d.ts"), 0);
      dropSession(session);
      // An idle session warms up from the completed index (warm.ts): it
      // writes no row, and the next edit's analysis reuses the parses it
      // kept. A file edited after the warm-up is parsed again (kept parses
      // are matched by text): the edit equals a cold index.
      write(
        "src/a.ts",
        "export function a(): number {\n  void 5;\n  return 2;\n}\n",
      );
      assert.equal((await indexOffline(indexSession())).sync.complete, true);
      const indexed = storeRows(graphAt(root));
      const warmed = indexSession();
      await executeGraph(
        { command: "sync", root, noSync: true },
        { session: warmed, warm: true },
      );
      assert.deepEqual(compareRows(indexed, storeRows(graphAt(root))), []);
      assert.ok(warmed.kept.size > 0);
      write(
        "src/a.ts",
        "export function a(): number {\n  void 6;\n  return 2;\n}\n",
      );
      const reused = statistics.keptParses;
      assert.equal((await indexOffline(warmed)).sync.complete, true);
      assert.ok(statistics.keptParses > reused);
      assert.deepEqual(
        await differencesFromCold(base, root, production, offline),
        [],
      );
      dropSession(warmed);
      // A parse is kept only under the options it was made with, those the
      // compiler binds a file and collects its imports with among them:
      // here only project 0 collects the script's JSX runtime import
      // (isolatedModules), so project a's edit must not find the global the
      // runtime declares.
      const jsx = { jsx: "preserve", moduleDetection: "legacy" };
      const runtime = tree({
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
        "a/main.ts": "export function main(): void {\n  void 1;\n}\n",
        "0/tsconfig.json": JSON.stringify({
          compilerOptions: { ...jsx, isolatedModules: true },
        }),
        "0/c.ts":
          '/// <reference path="../a/shared.tsx" />\nexport const c = 1;\n',
      });
      try {
        assert.equal(
          (await index(runtime.root, indexSession())).sync.complete,
          true,
        );
        const runtimeWarmed = indexSession();
        await executeGraph(
          { command: "sync", root: runtime.root, noSync: true },
          { session: runtimeWarmed, warm: true },
        );
        assert.ok(runtimeWarmed.kept.size > 0);
        runtime.write(
          "a/main.ts",
          "export function main(): void {\n  warmOnly();\n}\n",
        );
        assert.equal(
          (await index(runtime.root, runtimeWarmed)).sync.complete,
          true,
        );
        const store = openSqliteGraphStore(graphAt(runtime.root), undefined, {
          readOnly: true,
        });
        try {
          const call = graphStore
            .files(store)
            .find((file) => file.path === "a/main.ts")
            .result.links.find((link) => link.targetName === "warmOnly");
          assert.equal(call.data.targets, undefined);
          assert.equal(call.data.libraryFacts, undefined);
        } finally {
          graphStore.close(store);
        }
        assert.deepEqual(
          await differencesFromCold(runtime.base, runtime.root, production),
          [],
        );
        dropSession(runtimeWarmed);
      } finally {
        rmSync(runtime.base, { recursive: true, force: true });
      }
    } finally {
      rmSync(wasm.base, { recursive: true, force: true });
      rmSync(cancelled.base, { recursive: true, force: true });
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

const child = new URL(
  "./fixtures/graph-session/index-child.mjs",
  import.meta.url,
).pathname;
/** The stored name of every `.k` file, by path. */
function storedNames(root) {
  const store = openSqliteGraphStore(graphAt(root), undefined, {
    readOnly: true,
  });
  try {
    return Object.fromEntries(
      graphStore
        .files(store)
        .filter((file) => file.path.endsWith(".k"))
        .map((file) => [file.path, file.result.data?.name ?? null]),
    );
  } finally {
    graphStore.close(store);
  }
}

test("another process's complete index between the session's completion read and its baseline drops what the session kept", async () => {
  const { base, root, write } = tree({ "a.k": "k=alpha", "b.k": "k=beta" });
  try {
    const registry = languageRegistry([tableModule]);
    const session = indexSession({ registry });
    assert.equal((await index(root, session)).sync.complete, true);
    write("a.k", "k=ALPHA2");
    // The gate: the inventory event just before the run begins, after the
    // command read the completion record. The other process runs to
    // completion inside it (spawnSync returns when it has).
    let raced = 0;
    const raced_ = await executeGraph(
      { command: "index", root },
      {
        session,
        progress: (progress) => {
          if (progress.phase !== "inventory" || progress.done !== 0 || raced)
            return;
          raced++;
          const other = spawnSync(process.execPath, [child, root], {
            encoding: "utf8",
          });
          assert.equal(other.status, 0, other.stderr);
          assert.equal(JSON.parse(other.stdout).complete, true);
        },
      },
    );
    assert.equal(raced, 1);
    assert.equal(raced_.sync.complete, true);
    write("b.k", "k=beta2");
    assert.equal((await index(root, session)).sync.complete, true);
    assert.deepEqual(storedNames(root), { "a.k": "ALPHA2", "b.k": "beta2" });
    assert.deepEqual(await differencesFromCold(base, root, registry), []);
    // A warm-up stopped before it ends keeps nothing (warm.ts).
    const stop = new AbortController();
    const warming = indexSession({
      registry: languageRegistry([
        {
          ...tableModule,
          warm(context) {
            context.kept.set("table", "v1", [["a.k", "stale"]]);
            stop.abort();
          },
        },
      ]),
    });
    await assert.rejects(
      executeGraph(
        { command: "sync", root, noSync: true },
        { session: warming, signal: stop.signal, warm: true },
      ),
    );
    assert.ok(stop.signal.aborted);
    assert.equal(warming.kept.size, 0);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a session's Go inputs follow added, renamed and rewritten files; each step equals cold", async () => {
  // Each step can only equal cold if the session re-reads what it wrote:
  // the paths this run wrote before its reads, the stale paths of kept
  // symbols, and the stale paths of the kept projection (C-55 review).
  const { base, root, write } = tree({
    "go.mod": "module example.com/m\n\ngo 1.22\n",
    "a/a.go":
      "package a\n\ntype Base struct{ X int }\n\ntype Other struct{ Y int }\n\nfunc Hello() int { return 1 }\n",
    "b/b.go":
      'package b\n\nimport "example.com/m/a"\n\ntype S struct{ a.Base }\n\nfunc B() int { return a.Hello() + S{}.X }\n',
    "c/c.go": "package c\n\nfunc C() int { return 3 }\n",
  });
  const remove = (path) => rmSync(join(root, path));
  const steps = [
    [
      "add a/hello.go declaring World",
      () => write("a/hello.go", "package a\n\nfunc World() int { return 2 }\n"),
    ],
    [
      "use a.World() from c/c.go",
      () =>
        write(
          "c/c.go",
          'package c\n\nimport "example.com/m/a"\n\nfunc C() int { return a.World() }\n',
        ),
    ],
    [
      "rename the file",
      () => {
        remove("a/hello.go");
        write("a/world.go", "package a\n\nfunc World() int { return 2 }\n");
      },
    ],
    [
      "change b's embedded type",
      () =>
        write(
          "b/b.go",
          'package b\n\nimport "example.com/m/a"\n\ntype S struct{ a.Other }\n\nfunc B() int { return a.Hello() + S{}.Y }\n',
        ),
    ],
    [
      "break a/world.go's syntax",
      () => write("a/world.go", "package a\n\nfunc Planet( int { return 2 }\n"),
    ],
    [
      "mend it",
      () =>
        write("a/world.go", "package a\n\nfunc Planet() int { return 2 }\n"),
    ],
    [
      "embed a.Base in a type local to c's function",
      () =>
        write(
          "c/c.go",
          'package c\n\nimport "example.com/m/a"\n\nfunc C() int {\n\ttype L struct{ a.Base }\n\treturn a.Planet() + L{}.X\n}\n',
        ),
    ],
  ];
  try {
    const registry = await discoverLanguages();
    const session = indexSession({ registry });
    assert.equal((await index(root, session)).sync.complete, true);
    for (const [name, edit] of steps) {
      edit();
      assert.equal((await index(root, session)).sync.complete, true, name);
      assert.deepEqual(
        await differencesFromCold(base, root, registry),
        [],
        name,
      );
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a kept value that holds a resource is disposed once the session no longer keeps it", () => {
  const session = indexSession();
  const scope = {
    root: "/project",
    store: "/project/graph.sqlite",
    projectId: "p",
    configuration: [],
    settings: {},
  };
  const disposed = [];
  const value = (name) => ({
    name,
    [Symbol.dispose]: () => disposed.push(name),
  });
  const first = beginSessionRun(session, scope);
  confirmRun(first, null);
  runKept(first, "m", "1").set("a", "k", value("a"));
  runKept(first, "m", "1").set("b", "k", value("b"));
  completeRun(first, "c1");
  assert.deepEqual(disposed, []);
  // A completed run keeps only what it sets again.
  const second = beginSessionRun(session, scope);
  confirmRun(second, "c1");
  const state = runKept(second, "m", "1");
  state.set("a", "k", state.get("a", "k"));
  state.set("c", "k", value("c"));
  completeRun(second, "c2");
  assert.deepEqual(disposed, ["b"]);
  // A run that does not complete keeps nothing, taken or set.
  const third = beginSessionRun(session, scope);
  confirmRun(third, "c2");
  runKept(third, "m", "1").set("d", "k", value("d"));
  abandonRun(third);
  assert.deepEqual(disposed.sort(), ["a", "b", "c", "d"]);
  const fourth = beginSessionRun(session, scope);
  confirmRun(fourth, null);
  runKept(fourth, "m", "1").set("e", "k", value("e"));
  completeRun(fourth, "c3");
  dropSession(session);
  assert.deepEqual(disposed.sort(), ["a", "b", "c", "d", "e"]);
});
