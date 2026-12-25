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
  existsSync,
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
import { formatGraph } from "../dist/cli/graph.js";
import { createGraphView } from "../dist/mcp/graph-view.js";
import { nodeDetail } from "../dist/studio/code-graph-detail.js";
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
import { compareRows, storeRows } from "../scripts/reindex/dump.ts";
import { tableModule } from "./fixtures/graph-session/table-module.mjs";
import * as graphStore from "../dist/graph/store.js";
import { stopPoints } from "../dist/graph/numbered/stop-points.js";
import { projectSourceFilter } from "../dist/graph/commands-settings.js";
import {
  captureLive,
  fixedSource,
  liveInventory,
  noticeChange,
} from "../dist/graph/live-inventory.js";
import { graphWork } from "../dist/graph/work.js";
import { liveChildGroups } from "../dist/backends/child-groups.js";
import { keptInputBytes } from "../dist/graph/kept-input.js";
import { readBody, writeBody } from "../dist/graph/session-saved-body.js";
import { parseRust } from "../dist/graph/languages/rust/parse.js";
import { labelPositions } from "../dist/graph/languages/rust/positions.js";
import { until } from "./until.ts";
import { registrySource } from "./graph-rust-macro-lock.ts";
import { statistics } from "../dist/graph/languages/typescript/index.js";
import ts from "typescript";
import v8 from "node:v8";

/** The compiler's parsed file objects, to count the live ones. */
const SourceFile = Object.getPrototypeOf(
  ts.createSourceFile("count.ts", "", ts.ScriptTarget.Latest),
).constructor;

/** The checker's type objects, to count the live checkers. */
const Type = ts.objectAllocator.getTypeConstructor();

const graphAt = (root) => join(root, ".pymtheg/rebuildable/code-graph.sqlite");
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
    "resident-process.cacheSizes",
    "resident-process.cacheDropped",
    "resident-process.keptSetup",
    "resident-process.wordFilters",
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
    // A fixed project id: the kept facts hold digests of ids made from it,
    // and with about one random id in 250 such a digest shares a word
    // filter's bit with a changed name, so nameTexts counts a file more.
    mkdirSync(dirname(graphAt(root)), { recursive: true });
    graphStore.close(openSqliteGraphStore(graphAt(root), "session-edits"));
    // A session that may keep a program, as the sync child process's: the
    // Rust analysis keeps its process and every file's facts (resident.ts).
    const session = indexSession({ programBytes: 1024 * 1024 });
    // A return type of about 16 KB (a signature edit below).
    const wide = `(${Array(4000).fill("u8").join(", ")})`;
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
      // Signatures (setup never reads them): a call on the new type, and a
      // wide one the kept setup's counted size takes in.
      [
        "src/m.rs",
        `pub fn b() -> u32 {\n    e().count_ones()\n}\nfn e() -> u64 {\n    5\n}\npub fn c() -> ${wide} {\n    3\n}\n`,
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
    // And whether it stood for the check of the scope's old facts.
    const checkedSetup = [];
    const checks = () => graphWork.counts["analyze.rust.checkSetupReused"] ?? 0;
    // And the files read as text to find those spelling a changed name.
    const nameTexts = [];
    const texts = () => graphWork.counts["analyze.rust.nameTextsRead"] ?? 0;
    // And the resolver setups each edit builds.
    const madeSetups = [];
    const made = () => graphWork.counts["analyze.rust.setupsMade"] ?? 0;
    // And the kept setup's counted size in the last Rust edit's runs.
    let setupBytes = 0;
    const setupSize = () =>
      graphWork.counts["analyze.rust.residentSetupBytes"] ?? 0;
    for (const [path, text, memoHits] of edits) {
      const before = rustFacts();
      const setupBytesBefore = setupSize();
      const setupsBefore = setups();
      const checksBefore = checks();
      const textsBefore = texts();
      const madeBefore = made();
      // A step writes one file, or several (null: removed) in one run.
      for (const [name, body] of Array.isArray(path) ? path : [[path, text]])
        if (body === null) rmSync(join(root, name));
        else write(name, body);
      const { renames, scans } = statistics.modelMemo;
      const keptParses = statistics.keptParses;
      assert.equal((await index(root, session)).sync.complete, true);
      if (String(path).endsWith(".rs")) {
        setupBytes = setupSize() - setupBytesBefore;
        kept.push(rustFacts() - before);
        reusedSetup.push(setups() - setupsBefore);
        checkedSetup.push(checks() - checksBefore);
        nameTexts.push(texts() - textsBefore);
        madeSetups.push(made() - madeBefore);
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
    assert.deepEqual(kept, [0, 1, 0, 1, 1, 2]);
    // The first scoped edit makes the setup; an edit that keeps every
    // edited file's surface reuses it (a fresh setup is compared under the
    // test suite: setup-surface.ts); one that adds an item makes it anew.
    assert.deepEqual(reusedSetup, [0, 1, 0, 1, 0, 1]);
    // The check of the old facts runs first, from the setup the last run
    // kept (compared with a fresh one too), so the edit that adds an item
    // makes one setup, not two.
    assert.deepEqual(checkedSetup, [0, 1, 0, 1, 1, 1]);
    // An added call changes no surface, so the first edit's two passes share
    // one setup; so do later edits' with the kept one.
    assert.deepEqual(madeSetups, [1, 0, 0, 0, 1, 0]);
    // The first edit that changes a name reads every file (the edited one
    // twice); the next only the edited one, which alone can spell its names.
    assert.deepEqual(nameTexts, [0, 0, 0, 0, 4, 2]);
    // The setup it reused holds symbols whose data grew by the wide type.
    assert.ok(setupBytes > wide.length, `setup counted ${setupBytes}`);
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
      // Restoring the cache alone must invalidate the completed index.
      [() => cache(true), {}],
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
        `after ${Object.keys(files).join(", ") || "restoring the Cargo cache"}`,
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
    // An edit's facts, as the kept process counts them; then undone.
    const work = (name) => graphWork.counts[`analyze.rust.${name}`] ?? 0;
    const factsBefore = work("residentFactBytes");
    write("src/m.rs", body(9));
    assert.equal((await indexOffline(session)).sync.complete, true);
    const facts = work("residentFactBytes") - factsBefore;
    write("src/m.rs", body(8));
    assert.equal((await indexOffline(session)).sync.complete, true);
    dropSession(session);
    await until(() => liveChildGroups().length === 0);
    // A bound that holds that edit's facts but not its resolver setup or
    // caches (stored links, labels): they are dropped, the process kept and
    // used by the next edit, which makes its own setup and equals cold.
    const tight = indexSession({ programBytes: facts });
    const dropped = work("residentCacheDropped");
    const setupDropped = work("residentSetupDropped");
    write("src/m.rs", body(9));
    assert.equal((await indexOffline(tight)).sync.complete, true);
    assert.equal(work("residentCacheDropped") - dropped, 1);
    assert.equal(work("residentSetupDropped") - setupDropped, 1);
    const keptBefore = work("residentFactsKept");
    const setupBefore = setups();
    write("src/m.rs", body(10));
    assert.equal((await indexOffline(tight)).sync.complete, true);
    assert.ok(work("residentFactsKept") > keptBefore);
    assert.equal(setups() - setupBefore, 0);
    assert.deepEqual(
      await differencesFromCold(base, root, production, offline),
      [],
    );
    dropSession(tight);
    await until(() => liveChildGroups().length === 0);
    // Above its bound the session keeps nothing, and the edit equals cold.
    const bounded = indexSession({ programBytes: 1 });
    // Its bound on decoded inputs (Go's) is the program's where that is more
    // than their own, so a larger project keeps them too.
    assert.equal(bounded.keptInputBytes, keptInputBytes);
    assert.equal(
      indexSession({ programBytes: keptInputBytes + 1 }).keptInputBytes,
      keptInputBytes + 1,
    );
    const over = () => graphWork.counts["analyze.rust.residentOverBound"] ?? 0;
    assert.equal((await indexOffline(bounded)).sync.complete, true);
    const before = over();
    write("src/m.rs", body(11));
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
    // and not once the session is dropped. Counted live (the count collects),
    // more than once if need be: a function that V8 optimizes on its other
    // thread just then holds what it was last called with until that is done.
    const filesNamed = (name) =>
      v8
        .queryObjects(SourceFile, { format: "summary" })
        .filter((summary) => summary.includes(name)).length;
    const assertReleased = async (name, count = filesNamed) => {
      let left;
      for (let looks = 0; looks < 20 && left !== 0; looks++) {
        await new Promise((resolve) => setImmediate(resolve));
        left = count(name);
      }
      assert.equal(left, 0, name);
    };
    const wasm = tree({
      "tsconfig.json": JSON.stringify({
        compilerOptions: { strict: true, lib: ["esnext", "dom", "webworker"] },
      }),
      "w.ts":
        "export const valid = WebAssembly.validate(new ArrayBuffer(8));\n",
    });
    const merged = tree(
      Object.fromEntries(
        Array.from({ length: 6 }, (_, i) => [
          [
            `p${i}/tsconfig.json`,
            JSON.stringify({ compilerOptions: { baseUrl: ".", types: [] } }),
          ],
          ...["one", "two"].map((name) => [
            `p${i}/${name}.d.ts`,
            "declare namespace Widget { const create: () => string; }\n",
          ]),
          // A script's own name, which the checker's globalThis exports too.
          [`p${i}/name.d.ts`, "declare const make: () => string;\n"],
          [
            `p${i}/again.d.ts`,
            "export {};\ndeclare global { namespace globalThis { const make: () => number; } }\n",
          ],
          [`p${i}/use.ts`, "export const result = Widget.create();\n"],
        ]).flat(),
      ),
    );
    const env = (folder, major) => ({
      [`${folder}node_modules/@types/env/package.json`]: JSON.stringify({
        name: "@types/env",
        version: `${major}.0.0`,
        types: "index.d.ts",
      }),
      [`${folder}node_modules/@types/env/index.d.ts`]:
        "interface Env { one(): void }\ndeclare function env(): Env;\n",
    });
    const use =
      'import { made } from "lib/common";\nimport { later } from "lib/later";\nenv();\nmade.one();\nlater();\n';
    const libFrom = (...places) =>
      JSON.stringify({ compilerOptions: { paths: { "lib/*": places } } });
    const placesOf = (folder, options) => [
      [
        `${folder}/tsconfig.json`,
        JSON.stringify({
          compilerOptions: { paths: { "lib/*": ["../lib/*"] }, ...options },
        }),
      ],
      // Its own folder of packages, with nothing the others lack.
      [`${folder}/node_modules/${folder}/package.json`, "{}"],
      [`${folder}/use.ts`, use],
    ];
    const places = tree(
      Object.fromEntries([
        ...Object.entries(env("", "1")),
        [
          "lib/common.ts",
          '/// <reference types="env" />\nexport const made = env();\n',
        ],
        ...placesOf("a"),
        ...placesOf("b"),
        // These start with no type package: only a file names one.
        ...placesOf("c", { types: [] }),
        ...placesOf("d", { types: [] }),
        ...placesOf("e", { paths: { "lib/*": ["../other/*", "../lib/*"] } }),
      ]),
    );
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
      const parsed = statistics.libraryParses;
      assert.equal((await index(wasm.root, last)).sync.complete, true);
      await assertReleased("/w.ts");
      const once = statistics.libraryParses - parsed;
      assert.ok(once > 0);
      dropSession(last);
      await assertReleased("/w.ts");
      // A second program, with other options and some of the same library
      // files, parses none of them again.
      wasm.write("old/tsconfig.json", '{"compilerOptions":{"lib":["es5"]}}');
      wasm.write("old/o.ts", "export const o = [1].concat(2);\n");
      const programs = statistics.programs;
      assert.equal((await index(wasm.root)).sync.complete, true);
      assert.equal(statistics.programs - programs, 2);
      assert.equal(statistics.libraryParses - parsed, 2 * once);
      await assertReleased("/w.ts");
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
      await assertReleased("lib.dom.d.ts");
      dropSession(session);
      // Nor does a file that later programs use, or a session keeps, hold the
      // checker of a program that merged conflicting declarations of it.
      const checkers = () => v8.queryObjects(Type, { format: "count" });
      const live = [];
      let steps = 0;
      const merging = indexSession();
      const { sync } = await executeGraph(
        { command: "index", root: merged.root },
        {
          session: merging,
          progress: ({ phase }) => {
            // In the first of its six projects, and in the last.
            if (phase === "analyze" && [2, 17].includes(++steps))
              live.push(checkers());
          },
        },
      );
      assert.equal(sync.complete, true);
      assert.ok(live[0] > 0 && live[1] > 0 && live[1] < 3 * live[0], `${live}`);
      merged.write("p1/use.ts", "export const result = Widget.create() + 1;\n");
      assert.equal((await index(merged.root, merging)).sync.complete, true);
      await assertReleased("checkers", checkers);
      dropSession(merging);
      // Projects whose `paths` and type packages lead to the same places
      // share a program, until something appears that only one of them sees.
      const placed = indexSession();
      const indexed = async (name) => {
        const before = statistics.programs;
        assert.equal((await index(places.root, placed)).sync.complete, true);
        const programs = statistics.programs - before;
        assert.deepEqual(
          await differencesFromCold(places.base, places.root, production),
          [],
          name,
        );
        return programs;
      };
      /** The version of `env` that each project's call of a name leads to. */
      const versions = (name) => {
        const store = openSqliteGraphStore(graphAt(places.root));
        try {
          return ["a", "b", "c", "d", "e"]
            .map((folder) =>
              graphStore
                .links(store)
                .filter((link) => link.targetName === name)
                .find(({ file }) => file === `${folder}/use.ts`)
                ?.data.libraryFacts?.[0].version.at(0),
            )
            .map((version) => version ?? "-")
            .join("");
        } finally {
          graphStore.close(store);
        }
      };
      // One of a and b, one of c and d, one of e, and one of lib.
      assert.equal(await indexed("at first"), 4);
      assert.deepEqual(
        [versions("env"), versions("made.one")],
        ["11111", "11111"],
      );
      for (const [name, files, programs, called, made] of [
        [
          "a file no `paths` led to",
          { "lib/later.ts": "export const later = () => 1;\n" },
          ...[4, "11111", "11111"],
        ],
        [
          "a file only the `paths` of e look for first",
          { "other/common.ts": "export const made = { one: () => 2 };\n" },
          ...[4, "11111", "1111-"],
        ],
        [
          "b's `paths` led elsewhere",
          { "b/tsconfig.json": libFrom("../other/*") },
          ...[5, "11111", "1-11-"],
        ],
        [
          "and back",
          { "b/tsconfig.json": libFrom("../lib/*") },
          ...[4, "11111", "1111-"],
        ],
        ["a type package only b finds", env("b/", "2"), 5, "12111", "1211-"],
        [
          "a type package only d finds, which only a file names",
          env("d/", "3"),
          ...[6, "12131", "1213-"],
        ],
        [
          "b's type package gone again",
          { "b/node_modules/@types": null },
          ...[5, "11131", "1113-"],
        ],
        ["an edit", { "a/use.ts": `${use}env();\n` }, 1, "11131", "1113-"],
      ]) {
        for (const [path, text] of Object.entries(files))
          if (text === null)
            rmSync(join(places.root, path), { recursive: true });
          else places.write(path, text);
        assert.equal(await indexed(name), programs, name);
        assert.deepEqual(
          [versions("env"), versions("made.one")],
          [called, made],
          name,
        );
      }
      dropSession(placed);
    } finally {
      rmSync(wasm.base, { recursive: true, force: true });
      rmSync(cancelled.base, { recursive: true, force: true });
      rmSync(merged.base, { recursive: true, force: true });
      rmSync(places.base, { recursive: true, force: true });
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

test("an edit of a caller, in a project the called file never reads, settles the called file as a cold index does", async () => {
  const production = await discoverLanguages();
  const config = '{"compilerOptions":{"module":"nodenext"},"include":["."]}';
  const run = (name, body = "plugin.start();") =>
    `export function ${name}(plugin: any) { ${body} return plugin; }\n`;
  const calls = (body, names = "run") =>
    `import { ${names} } from "../lib/run.js";\nimport { X, Y, Z } from "../lib/kinds.js";\n${body}\n`;
  /** A function its module does not export, handed what another gives. */
  const own = (text = "") =>
    `import { made } from "./made.js";\nfunction own(item: any) { item.start(); }\nown(made(1));\nexport const more = 1;\n${text}`;
  const made = (kind) =>
    `import { ${kind} } from "./kinds.js";\nexport function made(on: any): any { void on; return new ${kind}(); }\n`;
  const writes = (body) =>
    `import { held } from "../lib/held.js";\nimport { X, Y, Z } from "../lib/kinds.js";\nvoid [X, Y, Z];\n${body}\n`;
  const kind = (name, member = "start") =>
    `export class ${name} { ${member}() {} }\n`;
  const { base, root, write } = tree({
    "lib/tsconfig.json": config,
    "lib/package.json": '{"name":"lib","type":"module","exports":"./index.ts"}',
    "lib/index.ts": "export const version = 1;\n",
    "lib/run.ts": run("run"),
    "lib/kinds.ts": kind("X") + kind("Y") + kind("Z"),
    "app/tsconfig.json": config,
    "app/package.json": '{"name":"app","private":true,"type":"module"}',
    "app/a.ts": calls("run(new X());"),
    "app/b.ts": calls("run;"),
    "app/result.ts": calls("run(new X()).start();"),
  });
  const session = indexSession();
  const reached = () =>
    graphWork.counts["analyze.typescript.filesReached"] ?? 0;
  /** What a call can reach, "?" with it where that is not all. */
  const targets = (file, name) => {
    const store = openSqliteGraphStore(graphAt(root), undefined, {
      readOnly: true,
    });
    try {
      const { data } = graphStore
        .links(store)
        .find(
          (link) =>
            link.file === file &&
            link.kind === "calls" &&
            link.targetName.endsWith(name),
        );
      const found = (data.targets ?? []).map(({ key }) =>
        key.replace(/^method:|\.start$/g, ""),
      );
      return [...found, ...(data.reason ? ["?"] : [])].join();
    } finally {
      graphStore.close(store);
    }
  };
  try {
    await index(root, session);
    assert.equal(targets("lib/run.ts", ".start"), "X,?");
    for (const [what, files, now, at = "lib/run.ts"] of [
      [
        "a caller hands over a Y",
        { "app/b.ts": calls("run(new Y());") },
        "X,Y,?",
      ],
      ["another kind", { "app/b.ts": calls("run(new Z());") }, "X,Z,?"],
      [
        "through a second function",
        {
          "app/b.ts": calls("pass(new Y());", "pass"),
          "lib/run.ts": `${run("run")}export function pass(item: any) { run(item); }\n`,
        },
        "X,Y,?",
      ],
      ["which nobody calls", { "app/b.ts": calls("") }, "X,?"],
      ["and goes", { "lib/run.ts": run("run") }, "X,?"],
      ["a value not known", { "app/b.ts": calls("run(globalThis.q);") }, "X,?"],
      ["no caller there", { "app/b.ts": calls("") }, "X,?"],
      [
        "the called function calls more",
        { "lib/run.ts": run("run", "plugin.stop?.(); plugin.start();") },
        "X,?",
      ],
      [
        "a kind loses the member",
        { "lib/kinds.ts": kind("X", "stop") + kind("Y") + kind("Z") },
        "?",
      ],
      [
        "and has it again",
        { "lib/kinds.ts": kind("X") + kind("Y") + kind("Z") },
        "X,?",
      ],
      ["a new file calls", { "app/new.ts": calls("run(new Z());") }, "X,Z,?"],
      ["not to be read", { "app/new.ts": calls("run(new Z(;") }, "X,?"],
      [
        "in bytes that are no text",
        { "app/new.ts": Buffer.from(calls("run(new Z()); // é"), "latin1") },
        "X,?",
      ],
      ["and goes", { "app/new.ts": null }, "X,?"],
      ["renamed, not by its callers", { "lib/run.ts": run("go") }, "?"],
      [
        "and by them",
        {
          "app/a.ts": calls("go(new X());", "go"),
          "app/b.ts": calls("go(new Y());", "go"),
          "app/result.ts": calls("go(new X()).start();", "go"),
        },
        "X,Y,?",
      ],
      [
        "one its module does not export",
        { "lib/made.ts": made("X"), "lib/own.ts": own() },
        "X,?",
        "lib/own.ts",
      ],
      [
        "what another file gives it",
        { "lib/made.ts": made("Y") },
        "Y,?",
        "lib/own.ts",
      ],
      [
        "a value another project writes",
        {
          "lib/held.ts":
            "export const held: any = {};\nheld.in.on.start();\n",
          "app/writes.ts": writes("held.in.on = new X();"),
        },
        "X,?",
        "lib/held.ts",
      ],
      [
        "another value there",
        { "app/writes.ts": writes("held.in.on = new Y();") },
        "Y,?",
        "lib/held.ts",
      ],
      [
        "written to another place",
        { "app/writes.ts": writes("held.on = new Y();") },
        "?",
        "lib/held.ts",
      ],
      [
        "written by what a function is handed",
        {
          "app/writes.ts": writes(
            "function put(item: any) { held.in.on = item; }\nput(new Z());",
          ),
        },
        "Z,?",
        "lib/held.ts",
      ],
      [
        "and by what it is handed now",
        {
          "app/writes.ts": writes(
            "function put(item: any) { held.in.on = item; }\nput(new X());",
          ),
        },
        "X,?",
        "lib/held.ts",
      ],
      [
        "the file that writes goes",
        { "app/writes.ts": null },
        "?",
        "lib/held.ts",
      ],
    ]) {
      for (const [name, text] of Object.entries(files))
        if (text === null) rmSync(join(root, name));
        else write(name, text);
      assert.equal((await index(root, session)).sync.complete, true, what);
      assert.equal(targets(at, ".start"), now, what);
      assert.deepEqual(
        await differencesFromCold(base, root, production),
        [],
        what,
      );
    }
    // Edits inside functions, where only this file is analysed again.
    const inside = (value) =>
      calls(
        `export function start() {\n  const made = ${value};\n  go(made);\n}\nstart();`,
        "go",
      );
    for (const [what, value, now] of [
      ["a call inside a function", "new Y()", "X,Y,?"],
      ["another kind in a local", "new Z()", "X,Z,?"],
      ["a value not known", "globalThis.q", "X,?"],
      ["and back", "new Y()", "X,Y,?"],
    ]) {
      write("app/b.ts", inside(value));
      const { sync } = await index(root, session);
      if (what !== "a call inside a function")
        assert.deepEqual(sync.report.analysisPaths, [
          { module: "typescript", path: "scoped" },
        ]);
      assert.equal(targets("lib/run.ts", ".start"), now, what);
      assert.deepEqual(
        await differencesFromCold(base, root, production),
        [],
        what,
      );
    }
    write("app/b.ts", calls("go(new Y());", "go"));
    await index(root, session);
    // What the function gives back is what each caller handed it, not all.
    assert.equal(targets("app/result.ts", ".start"), "?");
    // An edit that hands over what it did reaches no other file.
    const before = reached();
    write("app/b.ts", calls("go(new Y());\nconst more = 1;", "go"));
    await index(root, session);
    assert.equal(reached(), before);
    // The work grows with the calls, not with their square.
    const handedOn = async (line, times) => {
      const body = Array.from({ length: times }, (_, at) => line(at, times));
      write("app/many.ts", calls(body.join("\n"), "go"));
      const count = () => graphWork.counts["resolve.typescript.handedOn"] ?? 0;
      const start = count();
      await index(root, session);
      return count() - start;
    };
    for (const line of [
      (at) => `const v${at}: any = new X();\ngo(v${at});`,
      // Functions in a ring, where all that call one come to every other.
      (at, times) =>
        `export function f${at}(p: any) { f${(at + 1) % times}(p); p.start(); }\nexport function g${at}() { f${at}(new X()); f${at}(new Y()); }`,
    ]) {
      const some = await handedOn(line, 100);
      assert.ok(some > 0);
      const twice = await handedOn(line, 200);
      assert.ok(twice <= 2.2 * some, `${some} then ${twice}`);
    }
    rmSync(join(root, "app/many.ts"));
    await index(root, session);
  } finally {
    dropSession(session);
  }
  // The sentence with what is known, where each of the three shows a call.
  const asked = await executeGraph(
    { command: "callees", args: ["go"], root, noSync: true },
    {},
  );
  const known =
    /Possible: X\.start, Y\.start, by what the project shows \(app\/a\.ts, .*Other code may call go too\./;
  assert.match(formatGraph(asked), known);
  assert.ok(
    [...createGraphView(asked).linkRows.values()].some(
      ({ certainty, possible }) =>
        certainty === "unresolved" && known.test(possible),
    ),
  );
  // A graph an older version made, which had no keys for what files hand over.
  const graph = (options) =>
    openSqliteGraphStore(graphAt(root), undefined, options);
  const older = graph();
  const project = older.projectId;
  // With a file go its keys, whichever version removes it.
  older.db.exec("BEGIN; DELETE FROM file WHERE path='app/a.ts'");
  const left =
    "SELECT count(*) AS rows FROM fact_key WHERE file NOT IN (SELECT id FROM file)";
  assert.equal(older.db.prepare(left).get().rows, 0);
  older.db.exec("ROLLBACK");
  older.db.exec(
    "DROP TRIGGER fact_key_gone; DROP TABLE fact_key; DELETE FROM graph_meta WHERE key='command-complete'; UPDATE file SET version='older'",
  );
  graphStore.close(older);
  assert.equal(targets("lib/run.ts", ".start"), "X,Y,?");
  // Without the trigger alone, the next to open it for writing adds it.
  const kept = graph();
  kept.db.exec("DROP TRIGGER fact_key_gone");
  graphStore.close(kept);
  const again = graph();
  assert.ok(
    again.db
      .prepare("SELECT 1 FROM sqlite_master WHERE name='fact_key_gone'")
      .get(),
  );
  graphStore.close(again);
  // Brought up by a run that stopped there, then by a whole one.
  graphStore.close(graph());
  assert.equal((await index(root)).sync.complete, true);
  assert.deepEqual(await differencesFromCold(base, root, production), []);
  const store = graph({ readOnly: true });
  try {
    assert.equal(store.projectId, project);
    const { id } = graphStore
      .findSymbols(store)
      .find(({ name, file }) => name === "go" && file === "lib/run.ts");
    const [call] = nodeDetail(store, { type: "symbol", id }).handedOver;
    assert.match(call.known, known);
  } finally {
    graphStore.close(store);
  }
});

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
    // A file saved while a run goes on: before its first rows and after them,
    // for a sync (which is given its tree) and for a run that walks its own.
    // It finishes with what it read, and the next one takes the file. Neither
    // reads more records than the one that changed.
    const live = liveInventory(root, registry, () => projectSourceFilter(root));
    for (const [point, given, complete] of [
      ["claim", true, false],
      ["captured", true, true],
      ["captured", false, false],
    ]) {
      const name = `${point}, ${given ? "given its tree" : "walking"}`;
      const run = async () => {
        const inventory = fixedSource(
          await captureLive(live, new AbortController().signal),
          live.counter,
        );
        graphWork.counts = {};
        const { sync } = await executeGraph(
          { command: "sync", root },
          { session, ...(given && { inventory }) },
        );
        return [sync.complete, graphWork.counts["kept.input.recordsRead"]];
      };
      const save = (path, text) => {
        write(path, text);
        noticeChange(live, path);
      };
      save("c/c.go", `package c\n\nfunc C() string { return "${name}" }\n`);
      stopPoints.reached = (reached) => {
        if (reached !== point) return;
        stopPoints.reached = undefined;
        save("a/world.go", `package a\n\nfunc World() {} // ${name}\n`);
      };
      assert.deepEqual(await run(), [complete, 1], name);
      assert.equal(stopPoints.reached, undefined);
      assert.deepEqual(await run(), [true, 1], name);
      assert.deepEqual(await differencesFromCold(base, root, registry), []);
    }
    // An edit of another language makes the session forget nothing of Go's.
    write("web/other.ts", "export const other = 1;\n");
    assert.equal((await index(root, session)).sync.complete, true);
    for (const text of ["2", "3"]) {
      write("web/other.ts", `export const other = ${text};\n`);
      assert.equal((await index(root, session)).sync.complete, true);
      write("c/c.go", `package c\n\nfunc C() int { return ${text} }\n`);
      graphWork.counts = {};
      assert.equal((await index(root, session)).sync.complete, true);
      // At most the one that the last Go run wrote.
      assert.ok(graphWork.counts["kept.input.recordsRead"] <= 1);
      assert.ok(graphWork.counts["kept.input.recordsReused"] > 1);
    }
    assert.deepEqual(await differencesFromCold(base, root, registry), []);
    // The resolver's index shares data with the records that a session keeps:
    // it is kept with them or not at all, and holds nothing of a body, however
    // long one is.
    const cases = Array.from(
      { length: 300 },
      (_, i) => `case ${i}: return nil`,
    );
    write(
      "a/long.go",
      `package a\n\nfunc Long(x int) error {\n\tswitch x {\n${cases.join("\n")}\n}\nreturn nil\n}\n`,
    );
    for (const [keptInputBytes, both] of [
      [2 ** 20, true],
      [2 ** 10, false],
    ]) {
      const bounded = indexSession({
        registry,
        programBytes: 2 ** 24,
        keptInputBytes,
      });
      assert.equal((await index(root, bounded)).sync.complete, true);
      const [kept = new Map()] = [...bounded.kept.values()];
      assert.deepEqual(
        [kept.has("core:input"), kept.has("go:index")],
        [both, both],
      );
      // Of an unchanged file's links Go reads what its types embed alone.
      const records = kept.get("core:input")?.value.records.values() ?? [];
      const links = [...records].flatMap((file) => file.result.links);
      assert.deepEqual(
        new Set(links.map(({ kind }) => kind)),
        new Set(both ? ["embeds"] : []),
      );
      const files = kept.get("go:index")?.value.index.files.values() ?? [];
      for (const { fact } of files) assert.ok(!("predeclared" in fact));
      dropSession(bounded);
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
  // A module with nothing to do in a run keeps all it had.
  const idle = beginSessionRun(session, scope);
  confirmRun(idle, "c2");
  runKept(idle, "m", "1").keepAll();
  completeRun(idle, "c2");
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
  // A run left without a completion is known by what the store says it was
  // left at: another writer moves its number on, and a copy that went another
  // way to the same number has another run's mark.
  for (const [found, kept] of [
    ["7 a", true],
    ["8 a", false],
    ["7 b", false],
  ]) {
    const left = beginSessionRun(session, scope);
    confirmRun(left, null, "6 a");
    runKept(left, "m", "1").set("f", "k", "f");
    completeRun(left, null, "7 a");
    const next = beginSessionRun(session, scope);
    confirmRun(next, null, found);
    assert.equal(runKept(next, "m", "1").get("f", "k") === "f", kept);
    abandonRun(next);
  }
  // A saved value reads back equal, written in lines of bounded size (a
  // dense import graph: many entries each listing the same long names), and
  // one value saved under two names reads back as one object. A body cut
  // short is refused, and its file is closed.
  const folder = mkdtempSync(join(tmpdir(), "pym-saved-"));
  try {
    const names = Array.from({ length: 100 }, (_, i) =>
      `example.com/some/rather/long/import/path/number/${i}/`.repeat(3),
    );
    const record = {
      key: "k",
      packages: Array.from({ length: 1000 }, (_, i) => [`p${i}`, names, names]),
      pairs: Array.from({ length: 10_001 }, (_, i) => [`t${i}`, i % 2 === 0]),
      tricky: { ["__proto__"]: 1, nested: { short: [1, 2] } },
    };
    const path = join(folder, "body.json");
    writeBody(path, [
      ["go\u00001", "a", "k", record],
      ["go\u00001", "notes:a", "k", record],
      ["rust\u00001", "reads", "v", [["p", "s"]]],
    ]);
    const text = readFileSync(path, "utf8");
    const longest = Math.max(...text.split("\n").map((line) => line.length));
    assert.ok(longest <= 2 * 2 ** 20, `a line of ${longest} characters`);
    const read = readBody(path);
    assert.deepEqual(read[0][3], record);
    assert.equal(read[0][3], read[1][3]);
    assert.deepEqual(read[2], ["rust\u00001", "reads", "v", [["p", "s"]]]);
    const open = () =>
      existsSync("/proc/self/fd") ? readdirSync("/proc/self/fd").length : 0;
    const before = open();
    writeFileSync(path, text.slice(0, text.length >> 1));
    assert.throws(() => readBody(path));
    assert.equal(open(), before);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
