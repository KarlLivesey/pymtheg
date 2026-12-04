// SPDX-License-Identifier: MIT
import "./isolated-config.mjs";
// C-43: the opt-in Rust toolchain route (rust-analyzer SCIP). Most tests use
// a controlled fake rust-analyzer, cargo and rustc that emit fixed answers;
// the last ones run the real rust-analyzer when it is installed with
// rust-src. No test asserts a time; the hang is ended by the index's
// signal or a controlled clock after a readiness handshake.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  watch,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  LanguageRegistry,
  SqliteGraphStore,
  indexProject,
} from "../dist/graph/index.js";
import rust, { analysisInput } from "../dist/graph/languages/rust/index.js";
import { readScip, parseSymbol } from "../dist/graph/languages/rust/scip.js";
import {
  joinScip,
  libraryPath,
  nameSite,
} from "../dist/graph/languages/rust/toolchain-join.js";
import { setRunControls } from "../dist/graph/languages/rust/toolchain-route.js";
import { tomlString } from "../dist/graph/languages/rust/toolchain.js";
import { storagePath } from "../dist/storage/local.js";
import { toolchainState } from "../dist/graph/command-toolchain.js";
import { decideLink } from "../dist/graph/analysis.js";
import { queryGraph } from "../dist/graph/command-queries.js";
import { formatGraph } from "../dist/cli/graph.js";
import { GraphView } from "../dist/mcp/graph-view.js";
import {
  generate as generateOracle,
  REVIEW_SHAPES,
} from "./rust-cfg-oracle.mjs";
import { executeGraph } from "../dist/graph/commands.js";
import { graphConfig, graphToolchains } from "../dist/shared/config.js";
import { initializeWorkspace } from "../dist/project/workspace.js";
import { trustFile } from "../dist/project/local-trust.js";
import { controlledClock } from "./controlled-clock.mjs";
import { cargoMacro, cargoScript } from "./cargo-unit-fixtures.mjs";

const FIXTURE = fileURLToPath(
  new URL("./fixtures/graph-rust-toolchain/basic", import.meta.url),
);

// ---------------------------------------------------------------- SCIP

const varint = (n) => {
  const out = [];
  while (n > 127) {
    out.push((n & 127) | 128);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return out;
};
const field = (number, bytes) => [
  ...varint(number * 8 + 2),
  ...varint(bytes.length),
  ...bytes,
];
const textBytes = (s) => [...Buffer.from(s, "utf8")];
/** A SCIP index: documents of [line, startByte, endByte, symbol, definition?]. */
function encodeScip(documents) {
  const out = [];
  for (const [path, occurrences] of Object.entries(documents)) {
    const doc = [...field(1, textBytes(path))];
    for (const [line, start, end, symbol, def] of occurrences) {
      const range = [line, start, end].flatMap(varint);
      const occ = [
        ...field(1, range),
        ...field(2, textBytes(symbol)),
        ...(def ? [3 * 8, 1] : []),
      ];
      doc.push(...field(2, occ));
    }
    out.push(...field(2, doc));
  }
  return Buffer.from(out);
}
/** The SCIP position of `name` inside the nth occurrence of `context` in text. */
function at(text, context, name, nth = 0) {
  let index = -1;
  for (let i = 0; i <= nth; i++) {
    index = text.indexOf(context, index + 1);
    assert.ok(index >= 0, `no ${context} in the fixture`);
  }
  const offset = index + context.indexOf(name);
  const before = text.slice(0, offset);
  const line = before.split("\n").length - 1;
  const column = Buffer.byteLength(before.slice(before.lastIndexOf("\n") + 1));
  return [line, column, column + Buffer.byteLength(name)];
}

// ---------------------------------------------------------------- the fake toolchain

/**
 * A fake rust-analyzer, cargo and rustc. behaviour.json beside them says what
 * each answers; every run of `rust-analyzer scip` is counted and its working
 * directory and environment recorded.
 */
function fakeToolchain(dir, behaviour) {
  mkdirSync(dir, { recursive: true });
  const sysroot = join(dir, "sysroot");
  mkdirSync(
    join(
      sysroot,
      "lib",
      "rustlib",
      "src",
      "rust",
      behaviour.rustSrc === false ? "nothing" : "library",
    ),
    { recursive: true },
  );
  const full = {
    sysroot,
    runs: join(dir, "runs.txt"),
    analyzerCalls: join(dir, "analyzer-calls.txt"),
    processCalls: join(dir, "process-calls.txt"),
    seen: join(dir, "seen.json"),
    ready: join(dir, "ready.txt"),
    ...behaviour,
  };
  writeFileSync(join(dir, "behaviour.json"), JSON.stringify(full));
  const head = `#!${process.execPath}\nconst fs = require("fs"), path = require("path");\nconst b = JSON.parse(fs.readFileSync(path.join(__dirname, "behaviour.json"), "utf8"));\nconst a = process.argv.slice(2);\nfs.appendFileSync(b.processCalls, path.basename(process.argv[1]) + " " + a[0] + "\\n");\n`;
  const scripts = {
    rustc: `if (a[0] === "--print") { console.log(b.sysroot); process.exit(0); }
if (a[0] === "-vV") {
  if (b.pauseFifo && !fs.existsSync(b.pauseOnce)) { fs.mkdirSync(b.pauseOnce); fs.writeFileSync(b.pauseReady, "1"); fs.readFileSync(b.pauseFifo); }
  console.log("rustc 1.98.1 (fake)\\nbinary: rustc\\ncommit-hash: " + (b.rustcCommit ?? "0000") + "\\nhost: x86_64-unknown-linux-gnu\\nrelease: 1.98.1"); process.exit(0);
}
process.exit(2);`,
    cargo: `if (a[0] === "-vV") { console.log("cargo 1.98.1 (fake)\\nrelease: 1.98.1"); process.exit(0); }
// Cargo's own reading of its configuration (config get build.target).
if (a[0] === "-Zunstable-options" && a[1] === "config") {
  let v = b.configTarget;
  // As cargo reads these simple files: the project's, then CARGO_HOME's.
  if (v === undefined)
    for (const p of [".cargo/config.toml", path.join(process.env.CARGO_HOME ?? "", "config.toml")]) {
      try { const m = /^\\s*target\\s*=\\s*(.+)$/m.exec(fs.readFileSync(p, "utf8")); if (m) { v = m[1].trim(); break; } } catch {}
    }
  if (v === undefined) { console.error("error: config value \`build.target\` is not set"); process.exit(101); }
  console.log(v); process.exit(0);
}
// The effective cfg print; the rustflags' cfg go when every rustflags source is overridden.
if (a[0] === "rustc" && a.includes("--print")) {
  const extra = process.env.CARGO_ENCODED_RUSTFLAGS === "" ? [] : (b.rustflagsCfg ?? []);
  console.log(["debug_assertions", 'target_os="linux"', ...extra].join("\\n")); process.exit(0);
}
if (a[0] === "tree") {
  if (!b.tree) process.exit(2);
  console.log(b.tree.join("\\n").replaceAll("@ROOT@", process.cwd()));
  process.exit(0);
}
if (a[0] === "metadata") {
  fs.writeFileSync(path.join(__dirname, "cargo-args.json"), JSON.stringify(a));
  if (!b.metadata) { console.error("error: failed to get \`dep\` as a dependency (offline)"); process.exit(101); }
  if (b.extractedManifest) {
    const file = b.extractedManifest.replaceAll("@ROOT@", process.cwd());
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '[package]\\nname = "dependency"\\nversion = "0.1.0"\\n');
  }
  console.log(JSON.stringify(b.metadata).replaceAll("@ROOT@", process.cwd()));
  process.exit(0);
}
process.exit(2);`,
    "rust-analyzer": `fs.appendFileSync(b.analyzerCalls, a[0] + "\\n");
if (a[0] === "--version") { console.log("rust-analyzer 1.98.1 (fake 2026-09-01)"); process.exit(0); }
if (a[0] === "diagnostics") {
  process.stdout.write((b.diagnostics ?? "diagnostic scan complete\\n").replaceAll("@ROOT@", process.cwd()));
  process.exit(b.diagnosticsExit ?? 0);
}
if (a[0] === "scip") {
  fs.appendFileSync(b.runs, "run\\n");
  if (b.changeGitRef) fs.writeFileSync(b.changeGitRef, "b".repeat(40) + "\\n");
  fs.writeFileSync(b.seen, JSON.stringify({ cwd: process.cwd(), env: process.env, config: JSON.parse(fs.readFileSync(a[a.indexOf("--config-path") + 1], "utf8")),
    files: fs.readdirSync(process.cwd(), { recursive: true }).map(String).sort(), lib: fs.existsSync("src/lib.rs") ? fs.readFileSync("src/lib.rs", "utf8") : null,
    manifest: fs.existsSync("Cargo.toml") ? fs.readFileSync("Cargo.toml", "utf8") : null }));
  if (b.hang) { if (b.alive) fs.openSync(b.alive, "w"); fs.writeFileSync(b.ready, String(process.pid)); setInterval(() => {}, 1000); return; }
  if (b.noise) process.stdout.write("x".repeat(b.noise));
  if (b.scipExit) { console.error("error: the fake scip failed"); process.exit(b.scipExit); }
  if (b.garbage) { fs.writeFileSync(a[a.indexOf("--output") + 1], "not a scip index"); process.exit(0); }
  for (const o of b.buildOutputs ?? []) {
    const d = path.join(process.env.CARGO_TARGET_DIR, b.triple ?? "", "debug", "build", o.dir);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, "invoked.timestamp"), "");
    if (o.output) fs.writeFileSync(path.join(d, "output"), "");
  }
  for (const [dir, file] of b.fingerprints ?? []) {
    const d = path.join(process.env.CARGO_TARGET_DIR, b.triple ?? "", "debug", ".fingerprint", dir);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, file), "");
  }
  for (const file of b.deps ?? []) {
    const d = path.join(process.env.CARGO_TARGET_DIR, b.triple ?? "", "debug", "deps");
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, file), "");
  }
  for (const [name, content] of Object.entries(b.targetProfileFiles ?? {})) {
    const file = path.join(process.env.CARGO_TARGET_DIR, b.triple ?? "", "debug", name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content.replaceAll("@ROOT@", process.cwd()));
  }
  fs.copyFileSync(b.scip, a[a.indexOf("--output") + 1]);
  process.exit(0);
}
process.exit(2);`,
  };
  for (const [name, body] of Object.entries(scripts)) {
    writeFileSync(join(dir, name), head + body);
    chmodSync(join(dir, name), 0o755);
  }
  return full;
}
/**
 * Readiness handshake: resolves once the fake has written `path` (watched,
 * not polled), and fails at once if `running` settles first. No count or
 * clock bounds the wait.
 */
function ready(path, running) {
  return new Promise((resolve, reject) => {
    const watcher = watch(dirname(path), () => check());
    const done = (fn, value) => {
      watcher.close();
      fn(value);
    };
    const check = () => {
      if (existsSync(path)) done(resolve);
    };
    running.then(
      () =>
        done(
          reject,
          Error("the run ended before the fake rust-analyzer was ready"),
        ),
      (error) => done(reject, error),
    );
    check();
  });
}
const runs = (tools) =>
  existsSync(tools.runs)
    ? readFileSync(tools.runs, "utf8").split("\n").filter(Boolean).length
    : 0;

// ---------------------------------------------------------------- the gate project

const GATES = {
  "Cargo.toml":
    '[package]\nname = "gates"\nversion = "0.1.0"\nedition = "2021"\n',
  "Cargo.lock":
    'version = 4\n\n[[package]]\nname = "gates"\nversion = "0.1.0"\n',
  "src/lib.rs": `pub mod a;
pub mod b;
pub mod w;

pub fn caller(things: Vec<a::Thing>) {
    things.iter().for_each(|t| t.go());
    a::helper();
}

#[cfg(feature = "extra")]
pub fn gated(things: Vec<a::Thing>) {
    things.iter().for_each(|t| t.go());
}

pub fn variant(things: Vec<b::Other>) {
    things.iter().for_each(|o| o.run());
}

#[cfg(unix)]
pub fn plat() {}
#[cfg(windows)]
pub fn plat() {}
pub fn talk() {
    plat();
}
pub fn make() -> Vec<u8> {
    Vec::new()
}
`,
  // Sol review of 3d7fe37e, item 2: an item under an attribute macro the
  // route cannot see through, in its own module.
  "src/w.rs": `use crate::a;

#[external_attr]
pub fn wrapped(things: Vec<a::Thing>) {
    things.iter().for_each(|t| t.go());
}
`,
  "src/a.rs": `pub struct Thing;

impl Thing {
    pub fn go(&self) {}
}

pub fn helper() {}
`,
  "src/b.rs": `pub struct Other;

#[cfg(unix)]
impl Other {
    pub fn run(&self) {}
}

#[cfg(windows)]
impl Other {
    pub fn run(&self) {}
}

pub fn helper() {}
`,
};
const sym = (path) => `rust-analyzer cargo gates 0.1.0 ${path}`;
const GO = sym("a/impl#[Thing]go().");
const metadata = (extra = {}) => ({
  packages: [
    {
      id: "gates 0.1.0",
      name: "gates",
      version: "0.1.0",
      targets: [
        { kind: ["lib"], name: "gates", src_path: "@ROOT@/src/lib.rs" },
        ...(extra.targets ?? []),
      ],
    },
    ...(extra.packages ?? []),
  ],
  workspace_members: ["gates 0.1.0"],
  resolve: {
    nodes: [
      { id: "gates 0.1.0", deps: extra.deps ?? [] },
      ...(extra.nodes ?? []),
    ],
  },
});

/** The gate project's SCIP with the `t.go` site in caller() answered by `answer` (one or more symbols). */
function gateScip(answer = [GO], overrides = {}) {
  const lib = GATES["src/lib.rs"];
  const a = GATES["src/a.rs"];
  const b = GATES["src/b.rs"];
  const docs = {
    "src/lib.rs": [
      [...at(lib, "pub fn caller", "caller"), sym("caller()."), true],
      ...answer.map((symbol) => [...at(lib, "t.go()", "go"), symbol, false]),
      [
        ...at(lib, "a::helper()", "helper"),
        overrides.helper ?? sym("a/helper()."),
        false,
      ],
      [...at(lib, "t.go()", "go", 1), GO, false],
      [
        ...at(lib, "o.run()", "run"),
        overrides.run ?? sym("b/impl#[Other]run()."),
        false,
      ],
      ...(overrides.say
        ? [[...at(lib, "plat();", "plat"), overrides.say, false]]
        : []),
      ...(overrides.vecNew
        ? [[...at(lib, "Vec::new()", "new"), overrides.vecNew, false]]
        : []),
    ],
    ...(overrides.wrapped
      ? {
          "src/w.rs": [
            [
              ...at(GATES["src/w.rs"], "t.go()", "go"),
              overrides.wrapped,
              false,
            ],
          ],
        }
      : {}),
    "src/a.rs": [
      [...at(a, "pub struct Thing", "Thing"), sym("a/Thing#"), true],
      [...at(a, "pub fn go", "go"), GO, true],
      [...at(a, "pub fn helper", "helper"), sym("a/helper()."), true],
      ...(overrides.collision
        ? [[...at(a, "pub fn helper", "helper"), GO, true]]
        : []),
    ],
    "src/b.rs": [
      [...at(b, "pub fn run", "run"), sym("b/impl#[Other]run()."), true],
      [...at(b, "pub fn helper", "helper"), sym("b/helper()."), true],
    ],
  };
  return encodeScip(docs);
}

function writeProject(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

async function scratch(use) {
  const root = await mkdtemp(join(tmpdir(), "pym-rust-tc-"));
  try {
    return await use(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * Indexes `project` with the route on and the fake toolchain on PATH (or the
 * given environment). Returns the notes, the state and the links by site.
 */
async function index(project, work, options = {}) {
  const store = new SqliteGraphStore(
    join(
      work,
      options.store ?? `graph-${Math.random().toString(36).slice(2)}.sqlite`,
    ),
    "tc",
  );
  try {
    const report = await indexProject(
      project,
      new LanguageRegistry([rust]),
      store,
      {
        toolchainDirectory: join(
          work,
          options.toolchainDirectory ?? "toolchain",
        ),
        environment: options.environment,
        ...(options.rustInputs ? { rustInputs: options.rustInputs } : {}),
        ...(options.toolchains === null
          ? {}
          : { toolchains: options.toolchains ?? { rust: true } }),
        signal: options.signal ?? new AbortController().signal,
      },
    );
    const symbols = new Map(store.findSymbols().map((s) => [s.id, s]));
    const links = store.links().map((link) => ({
      ...link,
      targetSymbol: symbols.get(link.targetId),
    }));
    return {
      report,
      links,
      ...(options.query
        ? { query: queryGraph(store, "callees", options.query, 5, 100) }
        : {}),
      state: toolchainState({ rust: true }, report.toolchains, () =>
        store.toolchainLinkCounts("rust"),
      ).rust,
    };
  } finally {
    store.close();
  }
}
const note = (report, status) =>
  report.toolchains?.find((n) => n.note.status === status)?.note;
const goLinks = (dump) =>
  dump.links.filter(
    (l) =>
      l.file === "src/lib.rs" && l.kind === "calls" && l.targetName === "t.go",
  );
const environment = (tools, extra = {}) => ({
  PATH: dirname(tools.runs),
  HOME: join(dirname(tools.runs), "home"),
  CARGO_HOME: join(dirname(tools.runs), "cargo-home"),
  ...extra,
});

/** One gate case: the fake answers, then the route's counts and the caller's `t.go` link. */
let lastGateDump;
const gateDump = () => lastGateDump;
/** A link the route decided, by its written name. */
const decidedLink = (dump, name) =>
  dump.links.find((l) => l.targetName === name && l.data?.toolchain);
async function gateCase(answer, overrides = {}, behaviour = {}) {
  return await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, GATES);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip(answer, overrides));
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      ...behaviour,
      metadata: metadata(behaviour.metadata),
    });
    const dump = await index(project, root, {
      environment: environment(tools),
      query: behaviour.query,
    });
    const [caller, gated] = goLinks(dump).sort(
      (x, y) => x.range.start - y.range.start,
    );
    lastGateDump = dump;
    return {
      dump,
      caller,
      gated,
      join: note(dump.report, "available")?.join ?? {},
      decided: note(dump.report, "merged")?.decided ?? {},
    };
  });
}

// ---------------------------------------------------------------- settings

test("settings: this machine's trusted answer runs the Rust route; committed settings only turn it off; tool paths are local", () => {
  // C-44: only the local answer grants trust (D22).
  const config = (graph) => ({
    version: 1,
    scenarios: {},
    graph: graphConfig(graph),
  });
  const trusted = { trust: "trusted" };
  assert.deepEqual(graphToolchains(config({}), trusted), {
    go: true,
    rust: true,
  });
  assert.deepEqual(
    graphToolchains(config({ trust: "trusted" }), undefined),
    {},
  );
  assert.deepEqual(
    graphToolchains(config({ toolchain: { rust: true } }), undefined),
    {},
  );
  assert.deepEqual(
    graphToolchains(config({ toolchain: { rust: false } }), trusted),
    { go: true },
  );
  // A committed path is never used; a local one is.
  assert.deepEqual(
    graphToolchains(config({ toolchain: { rust: "/repo/ra" } }), trusted),
    { go: true, rust: true },
  );
  assert.deepEqual(
    graphToolchains(config({}), {
      ...trusted,
      toolchain: { rust: "/opt/ra/rust-analyzer" },
    }),
    { go: true, rust: "/opt/ra/rust-analyzer" },
  );
  assert.deepEqual(
    graphToolchains(config({ trust: "source-only" }), trusted),
    {},
  );
  assert.throws(
    () => graphConfig({ toolchain: { rust: "rust-analyzer" } }),
    /graph.toolchain.rust must be true, false or an absolute path to rust-analyzer/,
  );
});

// ---------------------------------------------------------------- reading SCIP

test("a toolchain record stands only on a link stored with its target; a kept source-only answer drops it", () => {
  const symbol = {
    id: "s1",
    projectId: "p",
    module: "rust",
    file: "src/lib.rs",
    key: "k1",
    kind: "function",
    name: "f",
    identity: "f",
    range: { start: 0, end: 1 },
    status: "clean",
  };
  const link = {
    id: "l1",
    projectId: "p",
    module: "rust",
    file: "src/lib.rs",
    origin: "parse",
    sourceId: null,
    kind: "calls",
    targetName: "f",
    range: { start: 2, end: 3 },
    targetId: null,
    targetStatus: null,
    candidates: [],
    resolution: "unresolved",
    data: {
      toolchain: { origin: "toolchain", from: "unresolved", target: "s1" },
    },
  };
  // The answer is stored: the record stands.
  const taken = decideLink(
    structuredClone(link),
    { linkId: "l1", targetId: "s1" },
    [symbol],
  );
  assert.equal(taken.targetId, "s1");
  assert.equal(taken.data.toolchain.target, "s1");
  assert.equal(taken.data.toolchainOutcome, undefined);
  // The resolve phase kept a source-only library target: the record goes.
  const kept = decideLink(
    structuredClone(link),
    {
      linkId: "l1",
      library: {
        ecosystem: "rust-std",
        unit: "core",
        symbol: "fmt::Debug::fmt",
        evidence: "qualified-path",
      },
    },
    [symbol],
  );
  assert.equal(kept.resolution, "library");
  assert.equal(kept.data.toolchain, undefined, JSON.stringify(kept.data));
  assert.equal(kept.data.toolchainOutcome, "kept:source-only");
  // A confirmation names no target and is left alone.
  const confirmed = decideLink(
    {
      ...structuredClone(link),
      data: { toolchain: { origin: "toolchain", from: "definite" } },
    },
    { linkId: "l1", targetId: "s1" },
    [symbol],
  );
  assert.equal(confirmed.data.toolchain.from, "definite");
  // Fifth review: an open link carrying candidates. Taken, the listed open
  // data goes with the list; kept, the data is the route-off data exactly,
  // in its order, with the outcome added last.
  const offData = {
    scope: "f",
    targets: ["s1", "s2"],
    targetCount: 2,
    uncertainty: "multiple-checkout-candidates",
    conditions: [],
  };
  const open = {
    ...structuredClone(link),
    data: {
      ...offData,
      toolchain: {
        origin: "toolchain",
        from: "candidates",
        target: "s1",
        clears: ["uncertainty", "targets", "targetCount"],
      },
    },
  };
  const openTaken = decideLink(
    structuredClone(open),
    { linkId: "l1", targetId: "s1" },
    [symbol],
  );
  assert.equal(
    JSON.stringify(openTaken.data),
    JSON.stringify({
      scope: "f",
      conditions: [],
      toolchain: { origin: "toolchain", from: "candidates", target: "s1" },
    }),
  );
  const openKept = decideLink(
    structuredClone(open),
    {
      linkId: "l1",
      library: {
        ecosystem: "rust-std",
        unit: "core",
        symbol: "fmt::Debug::fmt",
        evidence: "qualified-path",
      },
    },
    [symbol],
  );
  assert.equal(
    JSON.stringify(openKept.data),
    JSON.stringify({ ...offData, toolchainOutcome: "kept:source-only" }),
  );
});

test("the analysis input drops a previous run's record, outcome and library offer, and keeps the rest", () => {
  const input = analysisInput(
    {
      path: "src/lib.rs",
      result: {
        status: "clean",
        diagnostics: [],
        symbols: [],
        links: [
          {
            sourceKey: null,
            kind: "calls",
            targetName: "f",
            range: { start: 0, end: 1 },
            data: {
              scope: "g",
              conditions: [],
              toolchain: {
                origin: "toolchain",
                from: "unresolved",
                target: "x",
              },
              toolchainOutcome: "withheld:cfg-variant",
              toolchainLibrary: {
                library: { ecosystem: "cargo", unit: "dep", symbol: "f" },
              },
            },
          },
        ],
      },
    },
    new Map(),
  );
  assert.deepEqual(input.result.links[0].data, { scope: "g", conditions: [] });
});

test("D24 (PR 70 ruling): an offer the stored link does not take leaves it, and the outcome says why; the rest of the data is the route-off data exactly", () => {
  const symbol = {
    id: "s1",
    projectId: "p",
    module: "rust",
    file: "src/lib.rs",
    key: "k1",
    kind: "function",
    name: "f",
    identity: "f",
    range: { start: 0, end: 1 },
    status: "clean",
  };
  const offData = {
    scope: "f",
    uncertainty: "multiple-checkout-candidates",
    targets: ["s1"],
    targetCount: 1,
    blocked: true,
    receiverGap: "unverified",
    stdFallbackBlocked: true,
    opaqueAttributes: ["attribute"],
    cause: "unverified",
    assumes: ["unverified"],
    conditions: [],
  };
  const offer = {
    library: { ecosystem: "rust-std", unit: "core", symbol: "fmt::Debug::fmt" },
    written: "fmt",
    rustAnalyzer: "rust-analyzer (fake)",
    configuration: "host",
    routeOff: { ...offData },
    clears: Object.keys(offData).filter(
      (key) => !["scope", "conditions"].includes(key),
    ),
  };
  const link = {
    id: "l1",
    projectId: "p",
    module: "rust",
    file: "src/lib.rs",
    origin: "parse",
    sourceId: null,
    kind: "calls",
    targetName: "fmt",
    range: { start: 2, end: 3 },
    targetId: null,
    targetStatus: null,
    candidates: [],
    resolution: "unresolved",
    data: { ...offData, toolchainLibrary: offer },
  };
  const library = (symbolPath, evidence) => ({
    linkId: "l1",
    library: {
      ecosystem: "rust-std",
      unit: "core",
      symbol: symbolPath,
      evidence,
    },
  });
  const decided = (decision) =>
    decideLink(structuredClone(link), decision, [symbol]);
  // Applied: the stored target is the offer; the record stays.
  const applied = decided(
    library("fmt::Debug::fmt", "toolchain-declaring-path"),
  );
  assert.equal(applied.data.toolchainLibrary.written, "fmt");
  assert.equal(applied.data.toolchainOutcome, undefined);
  assert.deepEqual(Object.keys(applied.data), [
    "scope",
    "conditions",
    "toolchainLibrary",
  ]);
  assert.deepEqual(applied.data.toolchainLibrary.routeOff, offData);
  assert.equal(applied.data.toolchainLibrary.clears, undefined);
  const restored = analysisInput(
    {
      path: link.file,
      result: {
        symbols: [],
        links: [
          {
            ...applied,
            data: {
              ...applied.data,
              tcl: { ecosystem: "cargo", unit: "next", symbol: "f" },
              tcTrace: { receiver: false },
            },
          },
        ],
      },
    },
    new Map(),
  );
  assert.deepEqual(restored.result.links[0].data, {
    scope: "f",
    blocked: true,
    receiverGap: "unverified",
    stdFallbackBlocked: true,
    conditions: [],
    tcl: { ecosystem: "cargo", unit: "next", symbol: "f" },
    tcTrace: { receiver: false },
  });
  for (const [decision, outcome] of [
    [library("fmt::Debug::fmt", "qualified-path"), "library:agrees"],
    [library("fmt::Display::fmt", "qualified-path"), "library:kept-other-key"],
    [{ linkId: "l1", targetId: "s1" }, "library:kept-checkout"],
    [undefined, "library:not-applied"],
  ]) {
    const kept = decided(decision);
    assert.equal(
      JSON.stringify(kept.data),
      JSON.stringify({ ...offData, toolchainOutcome: outcome }),
      outcome,
    );
  }
});

test("tomlString reads a TOML string value in every quoting form", () => {
  assert.equal(
    tomlString("'aarch64-unknown-linux-gnu'"),
    "aarch64-unknown-linux-gnu",
  );
  assert.equal(tomlString('"x" # note'), "x");
  assert.equal(tomlString("'''riscv64gc'''"), "riscv64gc");
  assert.equal(tomlString('"a\\tb"'), "a\tb");
  assert.equal(tomlString("'unclosed"), undefined);
});

test("the SCIP reader reads documents, ranges, roles and rust-analyzer symbols; name sites end at the written name", () => {
  const docs = readScip(
    encodeScip({
      "src/a.rs": [
        [3, 4, 9, GO, true],
        [0, 0, 1, "local 2", false],
      ],
    }),
  );
  assert.deepEqual(docs, [
    {
      path: "src/a.rs",
      occurrences: [
        { range: [3, 4, 3, 9], symbol: GO, roles: 1 },
        { range: [0, 0, 0, 1], symbol: "local 2", roles: 0 },
      ],
    },
  ]);
  const p = parseSymbol("rust-analyzer cargo core 1.98.1 option/Option#None.");
  assert.deepEqual(
    [p.crate, p.version, p.path, p.kinds],
    [
      "core",
      "1.98.1",
      ["option", "Option", "None"],
      ["namespace", "type", "term"],
    ],
  );
  assert.deepEqual(parseSymbol(GO).kinds, [
    "namespace",
    "type",
    "typeparam",
    "method",
  ]);
  assert.equal(parseSymbol("local 7").local, true);
  const text = "let x = Vec::<u8>::new(); m!(); use a::b as c;";
  assert.deepEqual(nameSite(text, { start: 8, end: 22 }, "Vec::new"), {
    s: 19,
    e: 22,
  });
  assert.deepEqual(nameSite(text, { start: 26, end: 28 }, "m!"), {
    s: 26,
    e: 27,
  });
  assert.deepEqual(nameSite(text, { start: 36, end: 45 }, "a::b"), {
    s: 39,
    e: 40,
  });
  assert.equal(nameSite(text, { start: 8, end: 22 }, "Vec::old"), null);
  assert.throws(() => readScip(Buffer.from([0x12, 0x05, 0x0a])), /truncated/);
});

// ---------------------------------------------------------------- the join's gates

test("malformed protobuf definitions cannot make a SCIP local ID unique", () => {
  const path = "src/lib.rs";
  const text = "fn helper() {}\nfn caller(x: u32) { x; helper(); }\n";
  const span = (phrase, name) => {
    const start = text.indexOf(phrase) + phrase.indexOf(name);
    return { start, end: start + name.length };
  };
  const local = "local 7";
  const helper = "rust-analyzer cargo sample 0.1.0 helper().";
  const occurrence = (range, symbol, def = false) =>
    field(2, [
      ...field(1, range.flatMap(varint)),
      ...field(2, textBytes(symbol)),
      ...(def ? [3 * 8, 1] : []),
    ]);
  const run = (...extraDefinitions) => {
    const bytes = Buffer.from(
      field(2, [
        ...field(1, textBytes(path)),
        ...occurrence(at(text, "x: u32", "x"), local, true),
        ...extraDefinitions.flat(),
        ...occurrence(at(text, "x;", "x"), local),
        ...occurrence(at(text, "fn helper", "helper"), helper, true),
        ...occurrence(at(text, "helper();", "helper"), helper),
      ]),
    );
    return joinScip(
      readScip(bytes),
      [
        {
          path,
          text,
          symbolIds: ["helper", "caller"],
          result: {
            symbols: [
              {
                key: "helper",
                name: "helper",
                kind: "function",
                range: { start: 0, end: text.indexOf("\n") },
              },
              {
                key: "caller",
                name: "caller",
                kind: "function",
                range: { start: text.indexOf("fn caller"), end: text.length },
              },
            ],
            links: [
              {
                kind: "values",
                sourceKey: "caller",
                range: span("x;", "x"),
                targetName: "x",
                data: { localBinding: { name: "x", ...span("x: u32", "x") } },
              },
              {
                kind: "calls",
                sourceKey: "caller",
                range: span("helper();", "helper"),
                targetName: "helper",
              },
            ],
          },
        },
      ],
      { procMacroPackages: [] },
      true,
    );
  };

  assert.deepEqual(
    [...run().answers.get(path)],
    [
      [0, "caller"],
      [1, "helper"],
    ],
  );
  const ambiguous = run(
    occurrence([1, 0], local, true),
    occurrence([0, 0], helper, true),
  );
  assert.deepEqual(ambiguous.reasons.get(path), [
    "none:local-definition",
    "answer",
  ]);
  assert.deepEqual([...ambiguous.answers.get(path)], [[1, "helper"]]);
});

test("gates: a checkout answer at the link's own name site upgrades an unresolved link, and the link records it", async () => {
  const { caller, gated, decided, join: counts } = await gateCase();
  assert.equal(caller.resolution, "resolved");
  assert.equal(caller.targetSymbol.name, "go");
  assert.equal(caller.targetSymbol.file, "src/a.rs");
  const { routeOff, target: _target, ...record } = caller.data.toolchain;
  assert.deepEqual(record, {
    origin: "toolchain",
    rustAnalyzer: "rust-analyzer 1.98.1 (fake 2026-09-01)",
    configuration:
      "x86_64-unknown-linux-gnu (host), default features, all targets, cfg(test) on, build scripts and proc macros on, offline",
    upgrade: "definite",
    from: "unresolved",
    selection: "none-seen",
  });
  // The route-off data is kept whole beside the answer.
  assert.equal(typeof routeOff, "object");
  assert.equal(caller.data.uncertainty, undefined);
  // D17 clarified: an answer is definite for its configuration. The same
  // answer under a cfg other than test is decided, labelled.
  assert.equal(gated.resolution, "resolved");
  assert.equal(gated.data.toolchain.selection, "seen");
  assert.equal(gated.data.toolchain.selectionReason, "cfg-link");
  // `o.run()` meets the cfg-gated impls of b::Other: decided, labelled.
  const run = decidedLink(gateDump(), "o.run");
  assert.equal(run.data.toolchain.selectionReason, "selected-receiver");
  void decided;
  assert.ok(counts.answer >= 4);
});

for (const [name, answer, overrides, behaviour, why] of [
  [
    "a symbol of the wrong kind (a module for a call)",
    [sym("a/")],
    {},
    {},
    "filter:kind-incompatible",
  ],
  [
    "a symbol defined more than once in the index",
    [GO],
    { collision: true },
    {},
    "filter:collision",
  ],
  [
    "a trait-method declaration (dispatch)",
    [sym("a/Speak#go().")],
    {},
    {},
    "none:trait-declaration",
  ],
  ["a local binding", ["local 4"], {}, {}, "none:local"],
  [
    "two symbols at the site",
    [GO, sym("a/helper().")],
    {},
    {},
    "none:several-symbols-at-site",
  ],
  ["a crate root", [sym("crate/")], {}, {}, "filter:extern-crate"],
  [
    "a non-macro item of a proc-macro crate from another package",
    ["rust-analyzer cargo pm 0.1.0 thing()."],
    {},
    {
      metadata: {
        packages: [
          {
            id: "pm 0.1.0",
            name: "pm",
            targets: [
              {
                kind: ["proc-macro"],
                name: "pm",
                src_path: "/elsewhere/pm/src/lib.rs",
              },
            ],
          },
        ],
      },
    },
    "filter:proc-macro-crate-item",
  ],
  [
    // D24 applies library answers; a blanket impl has no nameable owner.
    "a library item of a blanket impl (no nameable owner)",
    ["rust-analyzer cargo alloc 1.98.1 string/impl#[T][ToString]go()."],
    {},
    {},
    "unapplied:library-blanket",
  ],
]) {
  test(`gates: ${name} takes no answer`, async () => {
    const { caller, join: counts } = await gateCase(
      answer,
      overrides,
      behaviour,
    );
    assert.equal(caller.resolution, "unresolved", caller.resolution);
    assert.equal(caller.data.toolchain, undefined);
    assert.ok(counts[why] >= 1, `${why}: ${JSON.stringify(counts)}`);
  });
}

// Seventh review, mutation table: the two gates that do not depend on the
// configuration and had no test.
test("gates: an answer outside the source-only candidate set is kept as the set, and counted", async () => {
  // `plat()`: source-only holds both cfg twins; the answer names
  // `a::helper`, which is not one of them.
  const { dump, decided } = await gateCase([GO], { say: sym("a/helper().") });
  const say = dump.links.find(
    (l) =>
      l.file === "src/lib.rs" && l.kind === "calls" && l.targetName === "plat",
  );
  assert.notEqual(say.resolution, "resolved", JSON.stringify(say));
  assert.equal(say.data.toolchain, undefined);
  assert.equal(say.data.toolchainOutcome, "kept:outside-candidate-set");
  assert.equal(decided["kept:outside-candidate-set"], 1);
});

test("D24 gates: a library answer outside a complete conditional target set is withheld", async () => {
  const base = await gateCase([GO]);
  const { dump, decided } = await gateCase([GO], {
    say: "rust-analyzer cargo core 1.98.1 mem/swap().",
  });
  const site = (value) =>
    value.links.find(
      (link) =>
        link.file === "src/lib.rs" &&
        link.kind === "calls" &&
        link.targetName === "plat",
    );
  const kept = site(dump);
  const original = site(base.dump);
  assert.ok(original.data.targets.length > 0);
  assert.match(original.data.uncertainty, /conditional-name-may-be-absent/);
  assert.equal(kept.data.toolchainLibrary, undefined);
  assert.equal(
    kept.data.toolchainOutcome,
    "library:kept:outside-candidate-set",
  );
  const { toolchainOutcome, ...data } = kept.data;
  assert.deepEqual(data, original.data);
  assert.equal(kept.resolution, original.resolution);
  assert.equal(decided["library:kept:outside-candidate-set"], 1);
});

test("D24: a kept source-only library target has no toolchain query label", async () => {
  const { dump } = await gateCase(
    [GO],
    { vecNew: "rust-analyzer cargo core 1.98.1 mem/swap()." },
    { query: ["make"] },
  );
  const kept = dump.links.find(
    (link) => link.file === "src/lib.rs" && link.targetName === "Vec::new",
  );
  assert.equal(kept.data.toolchainLibrary, undefined);
  assert.equal(kept.data.toolchainOutcome, "library:kept-other-key");
  const queried = dump.query.data.links.find((link) => link.id === kept.id);
  assert.equal(queried.decidedBy, undefined);
});

test("gates: a source-only library target is kept when the toolchain names a checkout symbol", async () => {
  // `Vec::new()`: source-only names std's `Vec::new`; the answer names a
  // checkout function.
  const { dump, decided } = await gateCase([GO], {
    vecNew: sym("a/helper()."),
  });
  void decided;
  const made = dump.links.find(
    (l) => l.file === "src/lib.rs" && l.targetName === "Vec::new",
  );
  assert.equal(made.resolution, "library", JSON.stringify(made));
  assert.equal(made.data.toolchain, undefined);
  // The analysis cannot see source-only library targets; the resolve
  // phase keeps the library target and withdraws the answer.
  assert.equal(made.data.toolchainOutcome, "kept:source-only");
  // Sol review of 3d7fe37e, item 8: the analysis decided it, the resolve
  // phase withdrew it: the state counts the stored links, so not this one.
  const stored = dump.links.filter(
    (l) => l.data?.toolchain && l.data.toolchain.from !== "definite",
  ).length;
  assert.equal(dump.state.upgradedLinks, stored);
  assert.equal(dump.state.upgradedSeen + dump.state.upgradedNoneSeen, stored);
});

test("gates: a source-only definite target the toolchain disagrees with is kept, and counted", async () => {
  const { dump, decided } = await gateCase([GO], {
    helper: sym("b/helper()."),
  });
  const helper = dump.links.find(
    (l) =>
      l.file === "src/lib.rs" &&
      l.kind === "calls" &&
      l.targetName === "a::helper",
  );
  assert.equal(helper.resolution, "resolved");
  assert.equal(helper.targetSymbol.file, "src/a.rs");
  assert.equal(helper.data.toolchain, undefined);
  assert.equal(decided["kept:source-only-differs"], 1);
  const merged = note(dump.report, "merged");
  assert.equal(merged.disagreements.length, 1);
  assert.equal(merged.disagreements[0].name, "a::helper");
  assert.equal(dump.state.disagreements, 1);
});

test("gates: a confirming answer marks the source-only link without changing it", async () => {
  const { dump, decided } = await gateCase();
  const helper = dump.links.find(
    (l) =>
      l.file === "src/lib.rs" &&
      l.kind === "calls" &&
      l.targetName === "a::helper",
  );
  assert.equal(helper.targetSymbol.file, "src/a.rs");
  assert.equal(helper.data.toolchain.from, "definite");
  assert.equal(helper.data.toolchain.target, undefined);
  assert.equal(decided["definite:definite"], 1);
  assert.equal(dump.state.state, "used");
  // The plain call, the cfg-gated twin and the cfg impl twin are upgraded.
  assert.equal(
    dump.state.upgradedLinks,
    3,
    JSON.stringify(
      dump.links
        .filter(
          (l) => l.data?.toolchain && l.data.toolchain.from !== "definite",
        )
        .map((l) => [l.kind, l.targetName, l.resolution]),
    ),
  );
  // D17 clarified: the state gives the upgrades by label, so every report can
  // give Level 2 counting only none-seen links.
  assert.equal(dump.state.upgradedSeen, 2);
  assert.equal(dump.state.upgradedNoneSeen, 1);
  assert.equal(dump.state.confirmedLinks, 1);
});

// ---------------------------------------------------------------- states

test("unavailable: no rust-analyzer, no rust-src, no Cargo.toml, a missing configured binary", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, GATES);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    const empty = join(root, "empty");
    mkdirSync(empty);
    const none = await index(project, root, {
      environment: { PATH: empty, HOME: root },
    });
    assert.equal(none.state.state, "unavailable");
    assert.equal(none.state.reason, "rust-analyzer was not found on PATH");
    const noSrc = fakeToolchain(join(root, "nosrc"), {
      scip,
      metadata: metadata(),
      rustSrc: false,
    });
    const missing = await index(project, root, {
      environment: environment(noSrc),
      toolchainDirectory: "t2",
    });
    assert.equal(missing.state.state, "unavailable");
    assert.match(
      missing.state.reason,
      /^rust-src is not installed for .*sysroot \(rustup component add rust-src\)$/,
    );
    assert.equal(runs(noSrc), 0);
    const named = await index(project, root, {
      environment: environment(noSrc),
      toolchains: { rust: join(root, "no-such", "rust-analyzer") },
      toolchainDirectory: "t3",
    });
    assert.match(named.state.reason, /no-such\/rust-analyzer does not exist$/);
    const bare = join(root, "bare");
    writeProject(bare, {
      "src/lib.rs": GATES["src/lib.rs"],
      "src/a.rs": GATES["src/a.rs"],
      "src/b.rs": GATES["src/b.rs"],
    });
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      metadata: metadata(),
    });
    const noManifest = await index(bare, root, {
      environment: environment(tools),
      toolchainDirectory: "t4",
    });
    assert.equal(noManifest.state.reason, "no Cargo.toml at the project root");
    // Unavailable leaves every link source-only.
    for (const dump of [none, missing, named, noManifest])
      assert.equal(
        dump.links.some((l) => l.data?.toolchain),
        false,
      );
  });
});

test("partial: offline cargo metadata fails, or a build script does not finish; no answer is applied", async () => {
  for (const [behaviour, reason] of [
    [
      { metadata: null },
      /^cargo metadata failed offline \(dependencies not in the crate cache\?\): error: failed to get `dep`/,
    ],
    [
      {
        metadata: metadata({
          targets: [
            {
              kind: ["custom-build"],
              name: "build-script-build",
              src_path: "@ROOT@/build.rs",
            },
          ],
        }),
        buildOutputs: [
          { dir: "gates-0123456789abcdef", output: false },
          { dir: "gates-fedcba9876543210", output: false },
        ],
      },
      /^build script of gates did not finish$/,
    ],
    [
      {
        metadata: metadata({
          packages: [
            {
              id: "pm 0.1.0",
              name: "pm",
              targets: [
                { kind: ["proc-macro"], name: "pm", src_path: "/x/src/lib.rs" },
              ],
            },
          ],
          nodes: [{ id: "pm 0.1.0" }],
          deps: [{ pkg: "pm 0.1.0", dep_kinds: [{ kind: null }] }],
        }),
        // C-43 review: cargo never attempted it (a dependency of the macro
        // failed to compile), so it left no fingerprint and no library.
      },
      /^proc macro pm was not built$/,
    ],
    [
      {
        metadata: metadata(),
        diagnostics:
          'at crate gates, file @ROOT@/src/lib.rs: Error Ra("macro-error", Error) from LineCol { line: 2, col: 4 } to LineCol { line: 2, col: 9 }: proc-macro panicked: planted panic\ndiagnostic scan complete\n',
      },
      /^a proc macro failed to expand in 1 file: src\/lib\.rs: proc-macro panicked: planted panic \(line 3\)$/,
    ],
    [
      { metadata: metadata(), diagnostics: "", diagnosticsExit: 101 },
      /^rust-analyzer diagnostics did not finish \(exited 101\), so proc-macro failures are unknown$/,
    ],
  ]) {
    await scratch(async (root) => {
      const project = join(root, "project");
      writeProject(project, GATES);
      const scip = join(root, "answer.scip");
      writeFileSync(scip, gateScip());
      const tools = fakeToolchain(join(root, "tools"), { scip, ...behaviour });
      const dump = await index(project, root, {
        environment: environment(tools),
      });
      assert.equal(dump.state.state, "partial");
      assert.match(dump.state.reason, reason);
      assert.equal(dump.state.upgradedLinks, 0);
      assert.equal(
        dump.links.some((l) => l.data?.toolchain),
        false,
      );
      assert.equal(note(dump.report, "merged"), undefined);
      // Never cached: whatever made it partial may be fixed outside the key.
      const again = await index(project, root, {
        environment: environment(tools),
      });
      assert.equal(again.state.cached, false);
      assert.equal(again.state.state, "partial");
    });
  }
});

test("not partial: packages cargo metadata lists but the run never builds, a finished build script, a built proc macro", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, GATES);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    const pm = {
      id: "pm 0.1.0",
      name: "pm",
      targets: [
        { kind: ["proc-macro"], name: "pm", src_path: "/x/src/lib.rs" },
      ],
    };
    const unused = {
      id: "opt 0.1.0",
      name: "opt",
      targets: [
        { kind: ["lib"], name: "opt", src_path: "/y/src/lib.rs" },
        {
          kind: ["custom-build"],
          name: "build-script-build",
          src_path: "/y/build.rs",
        },
      ],
    };
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      metadata: metadata({
        targets: [
          {
            kind: ["custom-build"],
            name: "build-script-build",
            src_path: "@ROOT@/build.rs",
          },
        ],
        packages: [pm, unused],
        // pm is needed; opt only as a dev-dependency of pm, which is not a
        // member, so the run never builds it.
        nodes: [
          {
            id: "pm 0.1.0",
            deps: [{ pkg: "opt 0.1.0", dep_kinds: [{ kind: "dev" }] }],
          },
          { id: "opt 0.1.0" },
        ],
        deps: [{ pkg: "pm 0.1.0", dep_kinds: [{ kind: null }] }],
      }),
      // A stale copy that never finished beside the completed units.
      buildOutputs: [{ dir: "gates-fedcba9876543210", output: false }],
      targetProfileFiles: {
        ...cargoScript("legacy", "gates", "@ROOT@/build.rs"),
        ...cargoMacro("legacy", "pm", "pm", "/x/src/lib.rs"),
      },
    });
    const dump = await index(project, root, {
      environment: environment(tools),
    });
    assert.equal(dump.state.state, "used", JSON.stringify(dump.state));
  });
});

/**
 * The gate project with a build script and a dependency on proc macro `pm`,
 * at `versions`; with `scripts`, each pm version has a build script too.
 * Version `i` keeps `src/lib.rs` and `build.rs` under `dir(i)`.
 */
function cargoUnitsMetadata(
  versions = ["0.1.0"],
  { scripts = false, dir = (i) => `/x${i}` } = {},
) {
  const pms = versions.map((version, i) => ({
    id: `pm ${version}`,
    name: "pm",
    version,
    targets: [
      { kind: ["proc-macro"], name: "pm", src_path: `${dir(i)}/src/lib.rs` },
      ...(scripts
        ? [
            {
              kind: ["custom-build"],
              name: "build-script-build",
              src_path: `${dir(i)}/build.rs`,
            },
          ]
        : []),
    ],
  }));
  return metadata({
    targets: [
      {
        kind: ["custom-build"],
        name: "build-script-build",
        src_path: "@ROOT@/build.rs",
      },
    ],
    packages: pms,
    nodes: pms.map(({ id }) => ({ id })),
    deps: pms.map(({ id }) => ({ pkg: id, dep_kinds: [{ kind: null }] })),
  });
}

test("Cargo artifacts prove completed builds in either layout and retain script inputs", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, GATES);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    for (const layout of ["unit", "legacy"]) {
      const input = join(root, `external-input-${layout}`);
      writeFileSync(input, "before");
      const tools = fakeToolchain(join(root, layout), {
        scip,
        targetProfileFiles: {
          ...cargoScript(layout, "gates", "@ROOT@/build.rs", {
            stdout: `cargo:rerun-if-changed=${input}\n`,
          }),
          ...cargoMacro(layout, "pm", "pm", "/x0/src/lib.rs"),
        },
        metadata: cargoUnitsMetadata(),
      });
      const opts = {
        environment: environment(tools),
        toolchainDirectory: layout,
      };
      const first = await index(project, root, opts);
      assert.equal(
        first.state.state,
        "used",
        `${layout}: ${JSON.stringify(first.state)}`,
      );
      assert.equal((await index(project, root, opts)).state.cached, true);
      // The script's declared input outside the checkout keys the cache.
      writeFileSync(input, "after with different bytes and size");
      assert.equal((await index(project, root, opts)).state.cached, false);
      assert.equal(runs(tools), 2);
    }
  });
});

test("a failed Cargo rebuild's leftovers leave the route partial in either layout", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, GATES);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    for (const layout of ["unit", "legacy"]) {
      const unit = layout === "unit";
      const complete = {
        ...cargoScript(layout, "gates", "@ROOT@/build.rs"),
        ...cargoMacro(layout, "pm", "pm", "/x0/src/lib.rs"),
      };
      // Cargo empties the success hash before a rebuild; the old stdout,
      // JSON and library stay.
      for (const [label, emptied, reason] of [
        [
          "script",
          unit
            ? "build/gates/0123456789abcdef/fingerprint/run-build-script-build-script-build"
            : ".fingerprint/gates-0123456789abcdef/run-build-script-build-script-build",
          "build script of gates did not finish",
        ],
        [
          "macro",
          unit
            ? "build/pm/abcdef0123456789/fingerprint/lib-pm"
            : ".fingerprint/pm-abcdef0123456789/lib-pm",
          "proc macro pm was not built",
        ],
      ]) {
        const name = `${layout}-${label}`;
        const tools = fakeToolchain(join(root, name), {
          scip,
          targetProfileFiles: { ...complete, [emptied]: "" },
          metadata: cargoUnitsMetadata(),
        });
        const opts = {
          environment: environment(tools),
          toolchainDirectory: name,
        };
        const dump = await index(project, root, opts);
        assert.equal(
          dump.state.state,
          "partial",
          `${name}: ${JSON.stringify(dump.state)}`,
        );
        assert.equal(dump.state.reason, reason, name);
        assert.equal(dump.state.upgradedLinks, 0);
        assert.equal((await index(project, root, opts)).state.cached, false);
      }
    }
  });
});

test("a version that reads or shares another version's roots leaves the route partial in either layout", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, GATES);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    // Two version folders whose roots are symlinks to one shared file.
    writeProject(join(root, "roots"), {
      "shared/src/lib.rs": "",
      "shared/build.rs": "",
    });
    for (const i of [0, 1]) {
      mkdirSync(join(root, "roots", `v${i}`, "src"), { recursive: true });
      symlinkSync(
        join(root, "roots/shared/src/lib.rs"),
        join(root, "roots", `v${i}`, "src/lib.rs"),
      );
      symlinkSync(
        join(root, "roots/shared/build.rs"),
        join(root, "roots", `v${i}`, "build.rs"),
      );
    }
    const own = (i) => `/x${i}`;
    const shared = () => "/s";
    const symlinked = (i) => join(root, "roots", `v${i}`);
    const pm = (layout, i, dir, inputs = {}) => ({
      ...cargoMacro(
        layout,
        "pm",
        "pm",
        `${dir(i)}/src/lib.rs`,
        `a00000000000000${i}`,
        inputs.macro,
      ),
      ...cargoScript(layout, "pm", `${dir(i)}/build.rs`, {
        run: `b00000000000000${i}`,
        compile: `c00000000000000${i}`,
        built: `d00000000000000${i}`,
        inputs: inputs.script,
      }),
    });
    const missing = "build script of pm did not finish (and 1 more)";
    for (const layout of ["unit", "legacy"])
      for (const [label, dir, files, reason] of [
        // Control: both versions compiled and ran their own roots.
        ["both", own, { ...pm(layout, 0, own), ...pm(layout, 1, own) }, null],
        // pm 0.2.0 failed; pm 0.1.0 read its roots with include_str!.
        [
          "include",
          own,
          pm(layout, 0, own, {
            macro: ["/x0/src/../../x1/src/lib.rs"],
            script: ["/x0/../x1/build.rs"],
          }),
          missing,
        ],
        // pm 0.2.0 failed; both versions name the same root files.
        ["shared", shared, pm(layout, 0, shared), missing],
        // pm 0.2.0 failed; their roots are symlinks to one file.
        ["symlinked", symlinked, pm(layout, 0, symlinked), missing],
        // Both succeeded, but one root cannot tell the units apart.
        [
          "shared-both",
          shared,
          { ...pm(layout, 0, shared), ...pm(layout, 1, shared) },
          missing,
        ],
      ]) {
        const name = `${layout}-${label}`;
        const tools = fakeToolchain(join(root, name), {
          scip,
          targetProfileFiles: {
            ...cargoScript(layout, "gates", "@ROOT@/build.rs"),
            ...files,
          },
          metadata: cargoUnitsMetadata(["0.1.0", "0.2.0"], {
            scripts: true,
            dir,
          }),
        });
        const opts = {
          environment: environment(tools),
          toolchainDirectory: name,
        };
        const dump = await index(project, root, opts);
        if (!reason) {
          assert.equal(
            dump.state.state,
            "used",
            `${name}: ${JSON.stringify(dump.state)}`,
          );
          continue;
        }
        assert.equal(
          dump.state.state,
          "partial",
          `${name}: ${JSON.stringify(dump.state)}`,
        );
        assert.equal(dump.state.reason, reason, name);
        assert.equal(dump.state.upgradedLinks, 0);
        assert.equal(
          dump.links.some((l) => l.data?.toolchain),
          false,
        );
        const warm = await index(project, root, opts);
        assert.equal(warm.state.cached, false, name);
        assert.equal(warm.state.upgradedLinks, 0, name);
        assert.equal(runs(tools), 2, name);
      }
  });
});

test("review: the expected units are what cargo tree builds; an optional dependency cargo metadata's resolve lists is not expected", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, GATES);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    // As jiff and defmt on actix-web: the resolve lists defmt, no enabled
    // feature turns it on, and cargo never builds it.
    const defmt = {
      id: "defmt 1.0.0",
      name: "defmt",
      version: "1.0.0",
      targets: [
        { kind: ["lib"], name: "defmt", src_path: "/z/src/lib.rs" },
        {
          kind: ["custom-build"],
          name: "build-script-build",
          src_path: "/z/build.rs",
        },
      ],
    };
    const behaviour = {
      scip,
      metadata: metadata({
        packages: [defmt],
        nodes: [{ id: "defmt 1.0.0" }],
        deps: [{ pkg: "defmt 1.0.0", dep_kinds: [{ kind: null }] }],
      }),
    };
    const withTree = fakeToolchain(join(root, "tools"), {
      ...behaviour,
      tree: ["gates v0.1.0 (@ROOT@)"],
    });
    const used = await index(project, root, {
      environment: environment(withTree),
    });
    assert.equal(used.state.state, "used", JSON.stringify(used.state));
    // Without cargo tree the resolve is walked, and the unbuilt build script
    // makes the index partial (erring towards partial).
    const noTree = fakeToolchain(join(root, "tools2"), behaviour);
    const walked = await index(project, root, {
      environment: environment(noTree),
      toolchainDirectory: "toolchain2",
    });
    assert.equal(walked.state.state, "partial");
    assert.equal(walked.state.reason, "build script of defmt did not finish");
  });
});

test("a library root rust-analyzer did not index makes the index partial", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, GATES);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, encodeScip({ "src/a.rs": [] }));
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      metadata: metadata(),
    });
    const dump = await index(project, root, {
      environment: environment(tools),
    });
    assert.equal(dump.state.state, "partial");
    assert.equal(
      dump.state.reason,
      "crate root src/lib.rs is not in the index",
    );
    // Seventh review 3: the incomplete index was not cached; once the
    // complete one is available, an explicit index uses it.
    writeFileSync(scip, gateScip());
    const again = await index(project, root, {
      environment: environment(tools),
    });
    assert.equal(again.state.state, "used", JSON.stringify(again.state));
    assert.equal(note(again.report, "available").cached, false);
    assert.equal(runs(tools), 2);
  });
});

// ---------------------------------------------------------------- D24: library answers

test("D24: the declaring path of a library symbol is its module path; impl items are Type::item or <Type as Trait>::item; blanket impls and crate roots have none", () => {
  const path = (symbol) => libraryPath(parseSymbol(symbol));
  const core =
    "rust-analyzer cargo core https://github.com/rust-lang/rust/library/core";
  assert.equal(path(`${core} ops/range/Range#`), "ops::range::Range");
  assert.equal(
    path(`${core} option/impl#[\`Option<T>\`]unwrap().`),
    "option::Option::unwrap",
  );
  assert.equal(
    path(`${core} result/impl#[\`Result<T, E>\`][Try]branch().`),
    "<result::Result as Try>::branch",
  );
  assert.equal(
    path(`${core} num/impl#[u64]to_be_bytes().`),
    "num::u64::to_be_bytes",
  );
  assert.equal(
    path("rust-analyzer cargo tempfile 3.27.0 dir/tempdir()."),
    "dir::tempdir",
  );
  assert.equal(path(`${core} option/Option#None.`), "option::Option::None");
  // A blanket impl (its self type is a type parameter) has no nameable owner.
  assert.equal(
    path("rust-analyzer cargo alloc 1 string/impl#[T][ToString]to_string()."),
    undefined,
  );
  assert.equal(path("rust-analyzer cargo tempfile 3.27.0 crate/"), undefined);
});

/** The gate project with `t.go` answered by `answer` and `dep` locked at 1.2.3. */
async function libraryCase(root, answer) {
  const project = join(root, "project");
  writeProject(project, {
    ...GATES,
    "Cargo.lock":
      'version = 4\n\n[[package]]\nname = "gates"\nversion = "0.1.0"\n\n[[package]]\nname = "dep"\nversion = "1.2.3"\n',
  });
  const scip = join(root, "answer.scip");
  writeFileSync(scip, gateScip([answer]));
  const tools = fakeToolchain(join(root, "tools"), {
    scip,
    metadata: metadata(),
  });
  const dump = await index(project, root, {
    environment: environment(tools),
    store: "library.sqlite",
    query: ["caller"],
  });
  assert.equal(dump.state.state, "used", JSON.stringify(dump.state));
  const off = await index(project, root, {
    environment: environment(tools),
    store: "library.sqlite",
    toolchains: null,
  });
  const cold = await index(project, root, {
    environment: environment(tools),
    store: "cold.sqlite",
    toolchains: null,
  });
  sameRows(off, cold);
  const [caller, gated] = goLinks(dump).sort(
    (x, y) => x.range.start - y.range.start,
  );
  return { dump, caller, gated };
}

test("D24: an unresolved link answered with a standard-library item becomes a library target keyed by the unit and declaring path, with the written path", async () => {
  await scratch(async (root) => {
    const { dump, caller, gated } = await libraryCase(
      root,
      "rust-analyzer cargo core 1.98.1 mem/swap().",
    );
    assert.equal(caller.resolution, "library");
    assert.deepEqual(
      caller.libraries.map(({ id: _id, ...t }) => t),
      [
        {
          ecosystem: "rust-std",
          unit: "core",
          symbol: "mem::swap",
          evidence: "toolchain-declaring-path",
        },
      ],
    );
    // Offered by the analysis with the written path; applied in the resolve
    // phase (the stored target's evidence records it).
    assert.equal(caller.data.toolchainLibrary.written, "t.go");
    assert.equal(caller.data.toolchain, undefined);
    const queried = dump.query.data.links.find((link) => link.id === caller.id);
    assert.equal(queried.decidedBy, "toolchain");
    const response = {
      ...dump.query,
      command: "callees",
      indexExists: true,
      counts: {
        files: 3,
        symbols: 0,
        links: dump.links.length,
        unresolved: 0,
        ambiguous: 0,
        library: 1,
      },
      sync: { mode: "unchanged", durationMs: null },
      failedFiles: [],
      staleFiles: [],
      warnings: [],
      modules: [],
    };
    assert.match(formatGraph(response), /library \(toolchain\) calls:/);
    const mcp = new GraphView(response)
      .page("links", 0, 100)
      .items.find((row) => row.ref === caller.id);
    assert.equal(mcp.decidedBy, "toolchain");
    for (const key of [
      "uncertainty",
      "targets",
      "targetCount",
      "opaqueAttributes",
      "cause",
      "assumes",
      "blocked",
      "receiverGap",
      "stdFallbackBlocked",
    ])
      assert.equal(caller.data[key], undefined, key);
    assert.equal(caller.data.toolchainLibrary.routeOff.blocked, true);
    assert.equal(caller.data.toolchainLibrary.clears, undefined);
    assert.ok(dump.state.libraryOffered >= 1, JSON.stringify(dump.state));
    // D17 clarified: the label and the complete route-off data.
    assert.equal(caller.data.toolchainLibrary.selection, "none-seen");
    assert.equal(caller.data.toolchainLibrary.selectionReason, undefined);
    assert.equal(typeof caller.data.toolchainLibrary.routeOff, "object");
    // The twin under cfg(feature = "extra") (answered here with the
    // checkout item) is decided for this configuration, labelled.
    assert.equal(gated.resolution, "resolved");
    assert.equal(gated.data.toolchain.selectionReason, "cfg-link");
  });
});

test("D24, D17 clarified: an answer in a dependency other than std, core and alloc is decided for this configuration and labelled dependency-on-trace", async () => {
  await scratch(async (root) => {
    const { caller } = await libraryCase(
      root,
      "rust-analyzer cargo dep 1.2.3 inner/impl#[Thing]go().",
    );
    assert.equal(caller.resolution, "library", JSON.stringify(caller.data));
    assert.equal(caller.libraries[0].ecosystem, "cargo");
    assert.equal(caller.libraries[0].unit, "dep");
    assert.equal(caller.data.toolchainLibrary.selection, "seen");
    assert.equal(
      caller.data.toolchainLibrary.selectionReason,
      "dependency-on-trace",
    );
  });
});

// ---------------------------------------------------------------- policy, cache, cancellation

/** Path, size and content of every file under a directory. */
function treeHash(dir) {
  const hash = createHash("sha256");
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const info = statSync(p);
      hash.update(`${p} ${info.size}\n`);
      if (info.isDirectory()) walk(p);
      else hash.update(readFileSync(p));
    }
  };
  walk(dir);
  return hash.digest("hex");
}

test("policy: rust-analyzer runs offline on a copy outside the project, with its own target dir and crate cache, in one configuration", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, {
      ...GATES,
      "target/debug/stale.txt": "old build output",
      "notes/data.txt": "read by a build script",
    });
    mkdirSync(join(project, ".git"));
    writeFileSync(join(project, ".git", "HEAD"), "ref: refs/heads/main\n");
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      metadata: metadata(),
    });
    const userCache = join(root, "cargo-home");
    writeProject(userCache, {
      "registry/cache/index.crates.io-0/dep-1.0.0.crate": "archive",
      "config.toml": "[net]\noffline = true\n",
    });
    const before = treeHash(project);
    const cacheBefore = treeHash(userCache);
    await index(project, root, { environment: environment(tools) });
    assert.equal(treeHash(project), before, "the project is never written");
    assert.equal(
      treeHash(userCache),
      cacheBefore,
      "the user's crate cache is never written",
    );
    const seen = JSON.parse(readFileSync(tools.seen, "utf8"));
    assert.equal(seen.cwd.startsWith(project), false);
    assert.equal(seen.cwd.startsWith(join(root, "toolchain", "rust")), true);
    assert.equal(seen.env.CARGO_NET_OFFLINE, "true");
    for (const name of ["CARGO_TARGET_DIR", "CARGO_HOME"]) {
      assert.equal(
        seen.env[name].startsWith(join(root, "toolchain", "rust", "run-")),
        true,
        name,
      );
    }
    assert.equal(seen.env.PATH.split(delimiter)[0], dirname(tools.runs));
    // The copy: sources and other files, no build output and no version control.
    assert.ok(
      seen.files.includes("src/lib.rs") &&
        seen.files.includes("notes/data.txt"),
    );
    assert.equal(
      seen.files.some((f) => f.startsWith("target") || f.startsWith(".git")),
      false,
    );
    assert.equal(seen.lib, GATES["src/lib.rs"]);
    assert.deepEqual(seen.config.cfg, { setTest: true });
    assert.equal(seen.config.cargo.allTargets, true);
    assert.deepEqual(seen.config.cargo.features, []);
    assert.equal(seen.config.cargo.noDefaultFeatures, false);
    // No run directory is left behind.
    assert.deepEqual(
      readdirSync(join(root, "toolchain", "rust")).filter((n) =>
        n.startsWith("run-"),
      ),
      [],
    );
  });
});

test("cache: unchanged inputs reuse the index; an edit to a Rust file, a manifest or another project file runs rust-analyzer again", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, GATES);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      metadata: metadata(),
    });
    const env = { environment: environment(tools) };
    const first = await index(project, root, env);
    assert.equal(first.state.cached, false);
    const second = await index(project, root, env);
    assert.equal(second.state.cached, true);
    assert.equal(second.state.key, first.state.key);
    assert.equal(runs(tools), 1);
    assert.deepEqual(
      second.links.map((l) => [l.id, l.resolution, l.targetId]),
      first.links.map((l) => [l.id, l.resolution, l.targetId]),
    );
    writeFileSync(
      join(project, "src/a.rs"),
      GATES["src/a.rs"] + "\npub fn more() {}\n",
    );
    const edited = await index(project, root, env);
    assert.equal(edited.state.cached, false);
    assert.equal(runs(tools), 2);
    writeFileSync(join(project, "data.txt"), "include_str! input");
    await index(project, root, env);
    assert.equal(runs(tools), 3);
    writeFileSync(
      join(project, "Cargo.toml"),
      GATES["Cargo.toml"] + "\n[features]\nextra = []\n",
    );
    await index(project, root, env);
    assert.equal(runs(tools), 4);
  });
});

test("cancellation: aborting the index ends a rust-analyzer that never finishes and leaves nothing running", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, GATES);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    // Exit handshake: the hanging fake holds the write end of this FIFO
    // open; when it dies, by any signal, the reader below sees its end.
    const alive = join(root, "alive.fifo");
    execFileSync("mkfifo", [alive]);
    const gone = new Promise((resolve, reject) => {
      const stream = createReadStream(alive);
      stream.on("data", () => {});
      stream.on("end", resolve);
      stream.on("error", reject);
    });
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      metadata: metadata(),
      hang: true,
      alive,
    });
    const controller = new AbortController();
    const indexing = index(project, root, {
      environment: environment(tools),
      signal: controller.signal,
    });
    // Readiness handshake: the fake writes its pid once it is running.
    await ready(tools.ready, indexing);
    controller.abort();
    const dump = await indexing;
    assert.deepEqual(
      dump.report.analysisErrors.map((e) => e.message),
      ["Indexing was cancelled"],
    );
    // The kill is asynchronous: the FIFO's end is the process's exit.
    await gone;
    assert.deepEqual(
      readdirSync(join(root, "toolchain", "rust")).filter((n) =>
        n.startsWith("run-"),
      ),
      [],
    );
  });
});

test("the run limit: a hang past the limit (a controlled clock) makes the route unavailable, not stuck", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, GATES);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      metadata: metadata(),
      hang: true,
    });
    const clock = controlledClock();
    const LIMIT = 123456;
    const real = {
      schedule: (cb, ms) =>
        ms === LIMIT ? clock.schedule(cb, ms) : setTimeout(cb, ms),
      cancel: (h) =>
        typeof h === "number" ? clock.cancel(h) : clearTimeout(h),
    };
    setRunControls({ clock: real, limitMs: LIMIT });
    try {
      const indexing = index(project, root, {
        environment: environment(tools),
      });
      await ready(tools.ready, indexing);
      assert.equal(clock.fireNext(), LIMIT);
      const dump = await indexing;
      assert.equal(dump.state.state, "unavailable");
      assert.match(dump.state.reason, /^rust-analyzer timed_out/);
      assert.equal(
        dump.links.some((l) => l.data?.toolchain),
        false,
      );
    } finally {
      setRunControls({});
    }
  });
});

// ---------------------------------------------------------------- off is unchanged

test("off: no setting stores no toolchain data and the same rows as an index before C-43 would", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, GATES);
    const off = await index(project, root, { toolchains: null });
    assert.equal(off.report.toolchains, undefined);
    assert.equal(
      off.links.some(
        (l) => l.data && ("toolchain" in l.data || "tc" in l.data),
      ),
      false,
    );
    const [caller] = goLinks(off);
    assert.equal(caller.resolution, "unresolved");
  });
});

test("graph answers report the Rust route's state beside Go's", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, GATES);
    // Trusted on this machine, with a local rust-analyzer path that does not exist.
    await initializeWorkspace(project, undefined, { trust: "trusted" });
    // The user's own answer file (C-44), outside the checkout.
    const file = trustFile();
    const answers = JSON.parse(readFileSync(file, "utf8"));
    answers.checkouts[realpathSync(project)].toolchain = {
      go: false,
      rust: join(root, "none", "rust-analyzer"),
    };
    writeFileSync(file, JSON.stringify(answers));
    const response = await executeGraph({ command: "index", root: project });
    assert.equal(response.trust, "trusted");
    assert.deepEqual(Object.keys(response.toolchain).sort(), [
      "rust",
      "setting",
    ]);
    assert.equal(response.toolchain.rust.state, "unavailable");
    assert.match(
      response.toolchain.rust.reason,
      /none\/rust-analyzer does not exist$/,
    );
  });
});

// ---------------------------------------------------------------- C-43 review: the route never makes source-only worse

const runFolders = (root) => {
  const dir = join(root, "toolchain", "rust");
  return existsSync(dir)
    ? readdirSync(dir).filter((n) => /^run-[0-9a-f-]{36}$/.test(n))
    : [];
};

test("review B2: a FIFO, an unreadable file and a read-only checkout leave the route used, every Rust file analysed and no run folder", async () => {
  for (const shape of ["fifo", "unreadable", "read-only"]) {
    await scratch(async (root) => {
      const project = join(root, "project");
      writeProject(project, { ...GATES, "notes/data.txt": "data" });
      if (shape === "fifo")
        execFileSync("mkfifo", [join(project, "notes", "pipe")]);
      if (shape === "unreadable") chmodSync(join(project, "notes/data.txt"), 0);
      const readOnly = (dir) => {
        for (const name of readdirSync(dir)) {
          const p = join(dir, name);
          if (statSync(p).isDirectory()) readOnly(p);
          else chmodSync(p, 0o444);
        }
        chmodSync(dir, 0o555);
      };
      if (shape === "read-only") readOnly(project);
      try {
        const scip = join(root, "answer.scip");
        writeFileSync(scip, gateScip());
        const tools = fakeToolchain(join(root, "tools"), {
          scip,
          metadata: metadata(),
        });
        const dump = await index(project, root, {
          environment: environment(tools),
        });
        assert.equal(
          dump.state.state,
          "used",
          shape + JSON.stringify(dump.state),
        );
        assert.equal(dump.report.failedCount, 0, shape);
        assert.deepEqual(dump.report.analysisErrors, [], shape);
        assert.deepEqual(runFolders(root), [], shape);
        const seen = JSON.parse(readFileSync(tools.seen, "utf8"));
        assert.equal(seen.files.includes("notes/pipe"), false, shape);
        assert.equal(seen.files.includes("src/lib.rs"), true, shape);
      } finally {
        // The scratch folder must be removable.
        execFileSync("chmod", ["-R", "u+rwX", project]);
      }
    });
  }
});

test("review B2: an unexpected failure in the route reports unavailable with its reason and keeps the source-only rows", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, GATES);
    const tools = fakeToolchain(join(root, "tools"), {
      scip: join(root, "none.scip"),
      metadata: metadata(),
    });
    const off = await index(project, root, { toolchains: null });
    // The toolchain folder is a file: creating the run folder fails.
    writeFileSync(join(root, "blocked"), "a file, not a folder");
    const dump = await index(project, root, {
      environment: environment(tools),
      toolchainDirectory: "blocked",
    });
    assert.equal(dump.state.state, "unavailable");
    assert.match(dump.state.reason, /^the toolchain route failed: /);
    assert.equal(dump.report.failedCount, 0);
    assert.deepEqual(dump.report.analysisErrors, []);
    assert.deepEqual(
      dump.links.map((l) => [l.id, l.resolution, l.targetId]),
      off.links.map((l) => [l.id, l.resolution, l.targetId]),
    );
  });
});

test("review B2: run folders of runs that are no longer live are swept; a live run's folder is kept", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, GATES);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      metadata: metadata(),
    });
    const work = join(root, "toolchain", "rust");
    const dead = join(work, "run-00000000-0000-4000-8000-000000000001");
    const live = join(work, "run-00000000-0000-4000-8000-000000000002");
    mkdirSync(join(dead, "project"), { recursive: true });
    // A read-only folder in the dead run, as a read-only checkout's copy.
    mkdirSync(join(dead, "project", "locked"));
    writeFileSync(join(dead, "project", "locked", "f"), "x");
    chmodSync(join(dead, "project", "locked"), 0o555);
    mkdirSync(live, { recursive: true });
    // Another process holds the live run's lock until told to stop.
    const holder = spawn(
      process.execPath,
      [
        "-e",
        "const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync(process.argv[1]);d.exec('BEGIN IMMEDIATE');console.log('held');process.stdin.on('data',()=>process.exit(0));",
        live + ".lock",
      ],
      { stdio: ["pipe", "pipe", "inherit"] },
    );
    await new Promise((resolve) => holder.stdout.once("data", resolve));
    try {
      await index(project, root, { environment: environment(tools) });
      assert.deepEqual(runFolders(root), [basename(live)]);
    } finally {
      holder.stdin.write("stop\n");
      await new Promise((resolve) => holder.once("exit", resolve));
    }
    // The holder is gone: the next run sweeps that folder too.
    writeFileSync(join(project, "notes.txt"), "changed");
    await index(project, root, { environment: environment(tools) });
    assert.deepEqual(runFolders(root), []);
  });
});

test("review of 90c66e77 item 9, Sol review item 6: the recorded configuration names the cfg flags Cargo's rustflags add, as Cargo reports them", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, GATES);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    // The fake answers as cargo does: its cfg print holds the rustflags'
    // cfg unless every rustflags source is overridden.
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      metadata: metadata(),
      rustflagsCfg: ["tokio_unstable"],
    });
    const dump = await index(project, root, {
      environment: environment(tools),
    });
    assert.equal(dump.state.state, "used", JSON.stringify(dump.state));
    assert.match(dump.state.configuration, /, rustflags --cfg tokio_unstable$/);
    const caller = goLinks(dump).sort(
      (x, y) => x.range.start - y.range.start,
    )[0];
    assert.match(caller.data.toolchain.configuration, /--cfg tokio_unstable/);
  });
});

test("review: [build] target is honoured and recorded; a list of targets, a target file and a rust-project.json are unavailable", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    const triple = "aarch64-unknown-linux-gnu";
    writeProject(project, {
      ...GATES,
      ".cargo/config.toml": '[build]\ntarget = "' + triple + '"\n',
    });
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      triple,
      // Cargo's own answer (Sol review of 3d7fe37e, item 6).
      configTarget: JSON.stringify(triple),
      metadata: metadata({
        targets: [
          {
            kind: ["custom-build"],
            name: "build-script-build",
            src_path: "@ROOT@/build.rs",
          },
        ],
      }),
      // The build script's output lives under target/<triple>/debug.
      targetProfileFiles: cargoScript("legacy", "gates", "@ROOT@/build.rs"),
    });
    const dump = await index(project, root, {
      environment: environment(tools),
    });
    assert.equal(dump.state.state, "used", JSON.stringify(dump.state));
    assert.match(
      dump.state.configuration,
      /^aarch64-unknown-linux-gnu \(\[build\] target\)/,
    );
    const args = JSON.parse(
      readFileSync(join(dirname(tools.runs), "cargo-args.json"), "utf8"),
    );
    assert.equal(args[args.indexOf("--filter-platform") + 1], triple);
  });
  for (const [files, reason, configTarget] of [
    [
      { ".cargo/config.toml": '[build]\ntarget = ["a-b-c", "d-e-f"]\n' },
      /names more than one build target/,
      '["a-b-c","d-e-f"]',
    ],
    [
      { ".cargo/config.toml": '[build]\ntarget = "my-board.json"\n' },
      /names a target file/,
      '"my-board.json"',
    ],
    [{ "rust-project.json": "{}" }, /rust-project\.json/],
  ])
    await scratch(async (root) => {
      const project = join(root, "project");
      writeProject(project, { ...GATES, ...files });
      const tools = fakeToolchain(join(root, "tools"), {
        scip: join(root, "none.scip"),
        metadata: metadata(),
        ...(configTarget ? { configTarget } : {}),
      });
      const dump = await index(project, root, {
        environment: environment(tools),
      });
      assert.equal(dump.state.state, "unavailable");
      assert.match(dump.state.reason, reason);
      assert.equal(runs(tools), 0);
    });
});

test("review: a toolchain outside rustup's toolchains folder is pinned by its sysroot path", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, GATES);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      metadata: metadata(),
    });
    await index(project, root, { environment: environment(tools) });
    const seen = JSON.parse(readFileSync(tools.seen, "utf8"));
    assert.equal(seen.env.RUSTUP_TOOLCHAIN, tools.sysroot);
  });
});

// ---------------------------------------------------------------- the real rust-analyzer

const haveRealAnalyzer = (() => {
  const dirs = (process.env.PATH ?? "").split(delimiter);
  return (
    dirs.some((dir) => dir && existsSync(join(dir, "rust-analyzer"))) &&
    dirs.some((dir) => dir && existsSync(join(dir, "cargo")))
  );
})();
const needsAnalyzer = haveRealAnalyzer
  ? {}
  : { skip: "no rust-analyzer on PATH (real toolchain route)" };

test(
  "real rust-analyzer: a workspace with a proc macro and a build script is used, upgrades links and writes nothing to the project",
  needsAnalyzer,
  async () => {
    await scratch(async (root) => {
      const project = join(root, "basic");
      cpSync(FIXTURE, project, { recursive: true });
      const before = treeHash(project);
      const dump = await index(project, root, { environment: process.env });
      if (
        dump.state.state === "unavailable" &&
        /rust-src/.test(dump.state.reason)
      )
        return; // no rust-src: nothing to check
      assert.equal(dump.state.state, "used", JSON.stringify(dump.state));
      assert.equal(treeHash(project), before);
      assert.equal(dump.state.disagreements, 0);
      const upgraded = dump.links.filter(
        (l) => l.data?.toolchain?.from === "unresolved",
      );
      const named = (file, name) =>
        upgraded.find((l) => l.file === file && l.targetName === name)
          ?.targetSymbol?.identity;
      // Design B: paths are decided through their bindings.
      const helper = dump.links.find(
        (l) => l.file === "app/src/lib.rs" && l.targetName === "util::helper",
      );
      assert.equal(helper?.data?.toolchain?.origin, "toolchain");
      assert.equal(helper?.targetSymbol?.identity, "helper");
      // run() calls code a build script generates (`generated()`) and a
      // derive's method (`Greeter.hello()`): macro output on the function's
      // trace, so its receiver calls are withheld (the trace is the whole
      // function up to the site, an over-approximation).
      for (const [name, identity] of [
        ["a.radius", "impl Circle::radius"],
        ["c.diameter", "impl Circle::diameter"],
        ["square.side", "impl Square::side"],
      ]) {
        const l = dump.links.find(
          (x) => x.file === "app/src/lib.rs" && x.targetName === name,
        );
        assert.equal(l?.targetSymbol?.identity, identity, name);
        assert.equal(l.data.toolchain.selectionReason, "selected-receiver");
      }
      // An opaque item may shadow the derive path: decided, labelled.
      assert.equal(
        dump.links.find(
          (l) =>
            l.file === "app/src/lib.rs" && l.targetName === "macros::Hello",
        )?.data?.toolchain?.selectionReason,
        "opaque-shadow",
      );
      // Dispatch on a trait object stays open: the toolchain names the declaration.
      const dispatch = dump.links.find(
        (l) => l.file === "app/src/lib.rs" && l.targetName === "s.area",
      );
      assert.notEqual(dispatch.resolution, "resolved");
      // D24: standard-library answers are applied as library targets.
      const library = dump.links.filter(
        (l) => l.libraries?.[0]?.evidence === "toolchain-declaring-path",
      );
      assert.ok(library.length >= 1, "no library answer was applied");
      assert.ok(
        library.every((l) =>
          ["rust-std", "cargo"].includes(l.libraries?.[0]?.ecosystem),
        ),
      );
      // Links whose traces meet a selection are labelled.
      assert.ok(
        dump.links.some((l) => l.data?.toolchain?.selection === "seen"),
      );
    });
  },
);

test(
  "C-80: a standalone proc macro needs completed library and test metadata; a selected consumer needs the dylib",
  needsAnalyzer,
  async (t) => {
    await scratch(async (root) => {
      const project = join(root, "workspace");
      const app = `[package]
name = "app"
version = "0.1.0"
edition = "2021"
[dependencies]
macros = { path = "../macros", optional = true, features = ["fail"] }
[features]
consumer = ["dep:macros"]
`;
      const macro = `extern crate proc_macro;
#[cfg(feature = "fail")]
compile_error!("active macro did not compile");
#[proc_macro]
pub fn unit(_: proc_macro::TokenStream) -> proc_macro::TokenStream {
    "()".parse().unwrap()
}
#[test]
fn harness() {}
`;
      writeProject(project, {
        "Cargo.toml":
          '[workspace]\nmembers = ["app", "macros"]\nresolver = "2"\n',
        "app/Cargo.toml": app,
        "app/src/lib.rs": `#[cfg(feature = "consumer")]
pub fn apply() { macros::unit!(); }
pub fn lookup(x: i32) -> i32 { x.abs() }
`,
        "macros/Cargo.toml": `[package]
name = "macros"
version = "0.1.0"
edition = "2021"
[lib]
proc-macro = true
[features]
fail = []
`,
        "macros/src/lib.rs": macro,
      });
      execFileSync("cargo", ["generate-lockfile", "--offline"], {
        cwd: project,
      });
      const options = { environment: process.env };
      const hash = treeHash(project);
      const first = await index(project, root, options);
      if (
        first.state.state === "unavailable" &&
        /rust-src/.test(first.state.reason)
      ) {
        t.skip("no rust-src for the installed analyzer");
        return;
      }
      assert.equal(first.state.state, "used", JSON.stringify(first.state));
      assert.equal(treeHash(project), hash);
      const warm = await index(project, root, options);
      assert.equal(warm.state.state, "used", JSON.stringify(warm.state));
      assert.equal(warm.state.cached, true);

      // Keep the real SCIP and Cargo proof, varying only the diagnostic exit.
      const analyzer = process.env.PATH.split(delimiter)
        .filter(Boolean)
        .map((dir) => join(dir, "rust-analyzer"))
        .find((file) => existsSync(file));
      const diagnosticExit = join(root, "diagnostic-exit");
      const wrapper = join(root, "diagnostic-analyzer");
      writeFileSync(
        wrapper,
        `#!${process.execPath}
const { readFileSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
if (args[0] === "diagnostics") {
  console.log('at crate app, file app/src/lib.rs: Error Ra("unresolved-import", Error) from LineCol { line: 0, col: 0 } to LineCol { line: 0, col: 1 }: unresolved import');
  console.log("diagnostic scan complete");
  process.exit(Number(readFileSync(${JSON.stringify(diagnosticExit)}, "utf8")));
}
const run = spawnSync(${JSON.stringify(analyzer)}, args, { stdio: "inherit" });
process.exit(run.status ?? 101);
`,
        { mode: 0o755 },
      );
      const diagnosticOptions = {
        ...options,
        toolchains: { rust: wrapper },
        toolchainDirectory: "diagnostic-toolchain",
      };
      writeFileSync(diagnosticExit, "101");
      const fatal = await index(project, root, diagnosticOptions);
      assert.equal(fatal.state.state, "partial", JSON.stringify(fatal.state));
      assert.ok(
        fatal.state.partial.includes("proc macro macros was not built"),
      );
      assert.ok(
        fatal.state.partial.includes(
          "rust-analyzer diagnostics did not finish (exited 101), so proc-macro failures are unknown",
        ),
      );
      assert.ok(
        fatal.links.every(
          (link) => !link.data?.toolchain && !link.data?.toolchainLibrary,
        ),
      );
      const cache = join(root, "diagnostic-toolchain", "rust");
      assert.ok(readdirSync(cache).every((name) => !name.startsWith("scip-")));

      writeFileSync(diagnosticExit, "1");
      const ordinary = await index(project, root, diagnosticOptions);
      assert.equal(
        ordinary.state.state,
        "used",
        JSON.stringify(ordinary.state),
      );
      assert.equal(ordinary.state.cached, false);

      writeFileSync(
        join(project, "macros/src/lib.rs"),
        macro + '#[cfg(test)]\ncompile_error!("macro test did not compile");\n',
      );
      const failedTest = await index(project, root, options);
      assert.equal(
        failedTest.state.state,
        "partial",
        JSON.stringify(failedTest.state),
      );
      assert.ok(
        failedTest.state.partial.includes("proc macro macros was not built"),
      );
      assert.ok(failedTest.links.every((link) => !link.data?.toolchain));

      writeFileSync(join(project, "macros/src/lib.rs"), macro);
      writeFileSync(
        join(project, "app/Cargo.toml"),
        app + 'default = ["consumer"]\n',
      );
      const active = await index(project, root, options);
      assert.equal(active.state.state, "partial", JSON.stringify(active.state));
      assert.ok(
        active.state.partial.includes("proc macro macros was not built"),
      );
      assert.ok(active.links.every((link) => !link.data?.toolchain));
    });
  },
);

test(
  "real rust-analyzer: a failing build script exits 0 and says nothing, and the route reports partial",
  needsAnalyzer,
  async () => {
    await scratch(async (root) => {
      const project = join(root, "basic");
      cpSync(FIXTURE, project, { recursive: true });
      writeFileSync(
        join(project, "app/build.rs"),
        'fn main() { panic!("a missing system library") }\n',
      );
      const dump = await index(project, root, { environment: process.env });
      if (
        dump.state.state === "unavailable" &&
        /rust-src/.test(dump.state.reason)
      )
        return;
      assert.equal(dump.state.state, "partial", JSON.stringify(dump.state));
      assert.equal(dump.state.reason, "build script of app did not finish");
      assert.equal(
        dump.links.some((l) => l.data?.toolchain),
        false,
      );
    });
  },
);

test(
  "real rust-analyzer: a version that only reads a failed version's roots leaves the route partial and uncached",
  needsAnalyzer,
  async () => {
    await scratch(async (root) => {
      const project = join(root, "basic");
      cpSync(FIXTURE, project, { recursive: true });
      // Two versions of pm with build scripts, inside the checkout but not
      // members. pm 0.1.0 compiles and reads pm 0.2.0's roots; pm 0.2.0
      // fails to compile both.
      const pm = (version, lib, build) => ({
        [`pm${version}/Cargo.toml`]: `[package]\nname = "pm"\nversion = "0.${version}.0"\nedition = "2021"\nbuild = "build.rs"\n[lib]\nproc-macro = true\n`,
        [`pm${version}/src/lib.rs`]: lib,
        [`pm${version}/build.rs`]: build,
      });
      writeProject(project, {
        "Cargo.toml":
          '[workspace]\nmembers = ["app", "macros"]\nexclude = ["pm1", "pm2"]\nresolver = "2"\n',
        ...pm(
          1,
          'const _V2: &str = include_str!("../../pm2/src/lib.rs");\n#[proc_macro]\npub fn m(_: proc_macro::TokenStream) -> proc_macro::TokenStream { proc_macro::TokenStream::new() }\n',
          'const _V2: &str = include_str!("../pm2/build.rs");\nfn main() {}\n',
        ),
        ...pm(
          2,
          'compile_error!("planted pm 0.2.0 failure");\n',
          'compile_error!("planted pm 0.2.0 build script failure");\nfn main() {}\n',
        ),
      });
      writeFileSync(
        join(project, "app/Cargo.toml"),
        readFileSync(join(project, "app/Cargo.toml"), "utf8") +
          'pm_one = { package = "pm", path = "../pm1" }\npm_two = { package = "pm", path = "../pm2" }\n',
      );
      const dump = await index(project, root, { environment: process.env });
      if (
        dump.state.state === "unavailable" &&
        /rust-src/.test(dump.state.reason)
      )
        return;
      assert.equal(dump.state.state, "partial", JSON.stringify(dump.state));
      assert.match(dump.state.reason, /^build script of pm did not finish/);
      assert.equal(dump.state.upgradedLinks, 0);
      assert.equal(
        dump.links.some((l) => l.data?.toolchain),
        false,
      );
      const warm = await index(project, root, { environment: process.env });
      assert.equal(warm.state.cached, false);
      assert.equal(warm.state.upgradedLinks, 0);
    });
  },
);

test(
  "real rust-analyzer: versions sharing a root, by path or symlink, leave the route partial and uncached when one fails",
  needsAnalyzer,
  async () => {
    for (const variant of ["lexical", "symlinked"])
      await scratch(async (root) => {
        const project = join(root, "basic");
        cpSync(FIXTURE, project, { recursive: true });
        const manifest = (version, lib, build) =>
          `[package]\nname = "pm"\nversion = "0.${version}.0"\nedition = "2021"\nbuild = "${build}"\n[lib]\nproc-macro = true\npath = "${lib}"\n`;
        const paths =
          variant === "lexical"
            ? ["../shared/lib.rs", "../shared/build.rs"]
            : ["src/lib.rs", "build.rs"];
        writeProject(project, {
          "Cargo.toml":
            '[workspace]\nmembers = ["app", "macros"]\nexclude = ["pm1", "pm2"]\nresolver = "2"\n',
          "shared/lib.rs":
            "#[proc_macro]\npub fn m(_: proc_macro::TokenStream) -> proc_macro::TokenStream { proc_macro::TokenStream::new() }\n",
          // The shared script fails only for pm 0.2.0.
          "shared/build.rs":
            'fn main() {\n  if env!("CARGO_PKG_VERSION") == "0.2.0" { panic!("planted pm 0.2.0 failure"); }\n}\n',
          "pm1/Cargo.toml": manifest(1, ...paths),
          "pm2/Cargo.toml": manifest(2, ...paths),
        });
        if (variant === "symlinked")
          for (const i of [1, 2]) {
            mkdirSync(join(project, `pm${i}/src`));
            symlinkSync(
              "../../shared/lib.rs",
              join(project, `pm${i}/src/lib.rs`),
            );
            symlinkSync("../shared/build.rs", join(project, `pm${i}/build.rs`));
          }
        writeFileSync(
          join(project, "app/Cargo.toml"),
          readFileSync(join(project, "app/Cargo.toml"), "utf8") +
            'pm_one = { package = "pm", path = "../pm1" }\npm_two = { package = "pm", path = "../pm2" }\n',
        );
        const dump = await index(project, root, { environment: process.env });
        if (
          dump.state.state === "unavailable" &&
          /rust-src/.test(dump.state.reason)
        )
          return;
        assert.equal(
          dump.state.state,
          "partial",
          `${variant}: ${JSON.stringify(dump.state)}`,
        );
        assert.match(dump.state.reason, /^build script of pm did not finish/);
        assert.equal(dump.state.upgradedLinks, 0, variant);
        assert.equal(
          dump.links.some((l) => l.data?.toolchain),
          false,
        );
        const warm = await index(project, root, { environment: process.env });
        assert.equal(warm.state.cached, false, variant);
        assert.equal(warm.state.upgradedLinks, 0, variant);
      });
  },
);

/** The reviewer's repro: Greeter also implements a trait with a hello() method. */
function withHiTrait(project) {
  const lib = join(project, "app/src/lib.rs");
  writeFileSync(
    lib,
    readFileSync(lib, "utf8") +
      "\npub trait Hi {\n    fn hello(&self) -> &'static str;\n}\n\nimpl Hi for Greeter {\n    fn hello(&self) -> &'static str {\n        \"hi\"\n    }\n}\n",
  );
}
const helloLink = (dump) =>
  dump.links.find(
    (l) => l.file === "app/src/lib.rs" && l.targetName === "Greeter.hello",
  );

test(
  "real rust-analyzer, review B1: a proc macro whose dependency fails to compile is never attempted; the route reports partial and applies no answer",
  needsAnalyzer,
  async () => {
    await scratch(async (root) => {
      const project = join(root, "basic");
      cpSync(FIXTURE, project, { recursive: true });
      writeProject(project, {
        "helper/Cargo.toml":
          '[package]\nname = "helper"\nversion = "0.1.0"\nedition = "2021"\n',
        "helper/src/lib.rs": 'pub fn name() -> u32 {\n    "no"\n}\n',
      });
      writeFileSync(
        join(project, "Cargo.toml"),
        '[workspace]\nmembers = ["app", "macros", "helper"]\nresolver = "2"\n',
      );
      writeFileSync(
        join(project, "macros/Cargo.toml"),
        readFileSync(join(project, "macros/Cargo.toml"), "utf8") +
          '\n[dependencies]\nhelper = { path = "../helper" }\n',
      );
      await rm(join(project, "Cargo.lock"), { force: true });
      withHiTrait(project);
      const dump = await index(project, root, { environment: process.env });
      if (
        dump.state.state === "unavailable" &&
        /rust-src/.test(dump.state.reason)
      )
        return;
      assert.equal(dump.state.state, "partial", JSON.stringify(dump.state));
      assert.ok(
        dump.state.partial.some((p) =>
          /^proc macro macros was not built$/.test(p),
        ),
        JSON.stringify(dump.state.partial),
      );
      assert.equal(
        dump.links.some((l) => l.data?.toolchain),
        false,
      );
      assert.equal(helloLink(dump)?.data?.toolchain, undefined);
    });
  },
);

test(
  "real rust-analyzer, review B1: a proc macro that panics while expanding makes the route partial (rust-analyzer diagnostics), with the file named",
  needsAnalyzer,
  async () => {
    await scratch(async (root) => {
      const project = join(root, "basic");
      cpSync(FIXTURE, project, { recursive: true });
      const macros = join(project, "macros/src/lib.rs");
      writeFileSync(
        macros,
        readFileSync(macros, "utf8").replace(
          "    let text = input.to_string();",
          '    let text = input.to_string();\n    if text.contains("Greeter") {\n        panic!("planted panic");\n    }',
        ),
      );
      withHiTrait(project);
      const dump = await index(project, root, { environment: process.env });
      if (
        dump.state.state === "unavailable" &&
        /rust-src/.test(dump.state.reason)
      )
        return;
      assert.equal(dump.state.state, "partial", JSON.stringify(dump.state));
      assert.match(
        dump.state.reason,
        /^a proc macro failed to expand in 1 file: app\/src\/lib\.rs: proc-macro panicked: planted panic/,
      );
      assert.equal(
        dump.links.some((l) => l.data?.toolchain),
        false,
      );
    });
  },
);

/** The second reviewer's shapes in one crate (review B1 and the kind match). */
const CFG_CRATE = {
  "Cargo.toml":
    '[package]\nname = "cfgs"\nversion = "0.1.0"\nedition = "2021"\n\n[features]\nnope = []\n',
  "src/lib.rs": [
    "// (b) module-level cfg twins through #[path]",
    "#[cfg(unix)]",
    '#[path = "sys/unix.rs"]',
    "mod imp;",
    "#[cfg(windows)]",
    '#[path = "sys/windows.rs"]',
    "mod imp;",
    "pub fn a_use_imp() -> u32 {",
    "    imp::platform_a()",
    "}",
    "",
    "// (a) redb's shape: one name re-exported from two cfg-gated modules",
    "#[cfg(unix)]",
    "mod optimized;",
    "#[cfg(unix)]",
    "pub use optimized::FileBackend;",
    "#[cfg(not(unix))]",
    "mod fallback;",
    "#[cfg(not(unix))]",
    "pub use fallback::FileBackend;",
    "pub fn backend() -> u32 {",
    "    FileBackend::new().size()",
    "}",
    "",
    "// (c) twins declared only inside a macro invocation, as cfg_if! does",
    "macro_rules! pick {",
    "    ($($i:item)*) => { $($i)* };",
    "}",
    "pick! {",
    "    #[cfg(unix)]",
    "    mod c_unix;",
    "    #[cfg(unix)]",
    "    use c_unix as c_sys;",
    "    #[cfg(not(unix))]",
    "    mod c_other;",
    "    #[cfg(not(unix))]",
    "    use c_other as c_sys;",
    "}",
    "pub fn open() -> u32 {",
    "    c_sys::c_open()",
    "}",
    "",
    "// The kind match: a module and the function a macro declares inside it",
    "macro_rules! accessor {",
    "    ($n:ident) => {",
    "        pub fn $n() -> u32 {",
    "            1",
    "        }",
    "    };",
    "}",
    "pub mod e_width {",
    "    accessor!(e_width);",
    "}",
    "pub fn width() -> u32 {",
    "    e_width::e_width()",
    "}",
    "",
    "// Trait associated items in generic code: the trait's declaration",
    "pub trait Shape {",
    "    const SIDES: u32;",
    "}",
    "pub fn sides<S: Shape>() -> u32 {",
    "    S::SIDES",
    "}",
    "",
    "// Second review: one name imported from two cfg-gated modules (the",
    "// source-only uncertainty is compound)",
    "mod q_a;",
    "mod q_b;",
    "#[cfg(unix)]",
    "use q_a::q_helper;",
    "#[cfg(windows)]",
    "use q_b::q_helper;",
    "pub fn q() -> u32 {",
    "    q_helper()",
    "}",
    "",
    "// Second review: cfg_attr(path) twins of one module",
    '#[cfg_attr(unix, path = "s_sys/unix.rs")]',
    '#[cfg_attr(windows, path = "s_sys/windows.rs")]',
    "mod s_sys;",
    "pub fn s() -> u32 {",
    "    s_sys::s_open()",
    "}",
    "",
    "// Third review: one module name aliased from two cfg-gated modules",
    "mod q2_a;",
    "mod q2_b;",
    "#[cfg(unix)]",
    "use q2_a as q_sys;",
    "#[cfg(windows)]",
    "use q2_b as q_sys;",
    "pub fn q2() -> u32 {",
    "    q_sys::q_helper2()",
    "}",
    "",
    "// Third review: one type re-exported from two cfg-gated modules",
    "mod q_ta;",
    "mod q_tb;",
    "#[cfg(unix)]",
    "pub use q_ta::QConn;",
    "#[cfg(not(unix))]",
    "pub use q_tb::QConn;",
    "pub fn qc() -> u32 {",
    "    let c = QConn::new();",
    "    c.q_send()",
    "}",
    "",
    "// Third review: cfg_attr(path) with the default file as the other twin",
    '#[cfg_attr(unix, path = "s2_unix.rs")]',
    "mod s2;",
    "pub fn s2f() -> u32 {",
    "    s2::s2_open()",
    "}",
    "",
    "// Fourth review: ungated items of different names, selected by cfg on",
    "// the `use` (rgb's ZGray shape)",
    "mod z_fmt;",
    "#[cfg(unix)]",
    "pub use z_fmt::ZGrayV08 as ZGray;",
    "#[cfg(not(unix))]",
    "pub use z_fmt::ZGrayV09 as ZGray;",
    "pub fn zgray() -> u32 {",
    "    ZGray::zg()",
    "}",
    "",
    "// Fourth review: renamed function twins in another module (brotli's",
    "// shape), called through the module from a third file",
    "pub mod third;",
    "mod zcall;",
    "",
    "// The narrowed guard: a module under cfg with no twin is answered",
    '#[cfg(not(feature = "nope"))]',
    "mod gated_ok;",
    "pub fn g() -> u32 {",
    "    gated_ok::g_fn()",
    "}",
    "",
    "// A plain call, decided by the route",
    "pub fn plain() -> u32 {",
    "    helper()",
    "}",
    "fn helper() -> u32 {",
    "    2",
    "}",
    "",
  ].join("\n"),
  "src/sys/unix.rs": "pub fn platform_a() -> u32 {\n    1\n}\n",
  "src/sys/windows.rs": "pub fn platform_a() -> u32 {\n    2\n}\n",
  "src/optimized.rs":
    "pub struct FileBackend;\n\nimpl FileBackend {\n    pub fn new() -> Self {\n        FileBackend\n    }\n    pub fn size(&self) -> u32 {\n        1\n    }\n}\n",
  "src/fallback.rs":
    "pub struct FileBackend;\n\nimpl FileBackend {\n    pub fn new() -> Self {\n        FileBackend\n    }\n    pub fn size(&self) -> u32 {\n        2\n    }\n}\n",
  "src/c_unix.rs": "pub fn c_open() -> u32 {\n    1\n}\n",
  "src/q_a.rs": "pub fn q_helper() -> u32 {\n    1\n}\n",
  "src/q_b.rs": "pub fn q_helper() -> u32 {\n    2\n}\n",
  "src/s_sys/unix.rs": "pub fn s_open() -> u32 {\n    1\n}\n",
  "src/s_sys/windows.rs": "pub fn s_open() -> u32 {\n    2\n}\n",
  "src/gated_ok.rs": "pub fn g_fn() -> u32 {\n    1\n}\n",
  "src/q2_a.rs": "pub fn q_helper2() -> u32 {\n    1\n}\n",
  "src/q2_b.rs": "pub fn q_helper2() -> u32 {\n    2\n}\n",
  "src/q_ta.rs":
    "pub struct QConn;\n\nimpl QConn {\n    pub fn new() -> Self {\n        QConn\n    }\n    pub fn q_send(&self) -> u32 {\n        1\n    }\n}\n",
  "src/q_tb.rs":
    "pub struct QConn;\n\nimpl QConn {\n    pub fn new() -> Self {\n        QConn\n    }\n    pub fn q_send(&self) -> u32 {\n        2\n    }\n}\n",
  "src/s2.rs": "pub fn s2_open() -> u32 {\n    1\n}\n",
  "src/s2_unix.rs": "pub fn s2_open() -> u32 {\n    2\n}\n",
  "src/z_fmt.rs":
    "pub struct ZGrayV08;\n\nimpl ZGrayV08 {\n    pub fn zg() -> u32 {\n        8\n    }\n}\n\npub struct ZGrayV09;\n\nimpl ZGrayV09 {\n    pub fn zg() -> u32 {\n        9\n    }\n}\n",
  "src/third.rs":
    "mod z_multi;\nmod z_single;\n#[cfg(unix)]\npub use self::z_multi::compress_multi as z_compress;\n#[cfg(not(unix))]\npub use self::z_single::compress as z_compress;\n",
  "src/third/z_multi.rs": "pub fn compress_multi() -> u32 {\n    1\n}\n",
  "src/third/z_single.rs": "pub fn compress() -> u32 {\n    2\n}\n",
  "src/zcall.rs": "pub fn zc() -> u32 {\n    crate::third::z_compress()\n}\n",
  "src/c_other.rs": "pub fn c_open() -> u32 {\n    2\n}\n",
};

test(
  "real rust-analyzer, second review B1: cfg on whole modules, twins in a cfg_if!-style macro and conditional candidates are decided for this configuration and labelled; a module is never the answer for a function",
  needsAnalyzer,
  async () => {
    await scratch(async (root) => {
      const project = join(root, "cfgs");
      writeProject(project, CFG_CRATE);
      const dump = await index(project, root, { environment: process.env });
      if (
        dump.state.state === "unavailable" &&
        /rust-src/.test(dump.state.reason)
      )
        return;
      assert.equal(dump.state.state, "used", JSON.stringify(dump.state));
      const link = (name) =>
        dump.links.find(
          (l) => l.file === "src/lib.rs" && l.targetName === name,
        );
      // The route ran: the plain call is decided by it.
      assert.equal(link("helper").targetSymbol?.identity, "helper");
      for (const name of [
        "imp::platform_a",
        "FileBackend::new",
        "c_sys::c_open",
        "q_helper",
        "s_sys::s_open",
        "q_sys::q_helper2",
        "QConn::new",
        "c.q_send",
        "s2::s2_open",
        "ZGray::zg",
      ]) {
        const l = link(name);
        assert.ok(l, name);
        // D17 clarified: decided for this configuration, or left open; when
        // decided, the label says a selection was seen.
        if (l.data?.toolchain && l.data.toolchain.from !== "definite")
          assert.equal(
            l.data.toolchain.selection,
            "seen",
            name + ": " + JSON.stringify(l.data.toolchain),
          );
      }
      // Fourth review: every link into the cfg-selected `use` twins stays as
      // source-only left it, including the call from another file.
      for (const l of dump.links.filter(
        (l) =>
          (l.file === "src/lib.rs" && /^ZGray(::|$)/.test(l.targetName)) ||
          (l.file === "src/zcall.rs" && /z_compress$/.test(l.targetName)),
      )) {
        if (l.data?.toolchain && l.data.toolchain.from !== "definite")
          assert.equal(
            l.data.toolchain.selection,
            "seen",
            `${l.file} ${l.targetName}: ${JSON.stringify(l.data)}`,
          );
      }
      assert.ok(
        dump.links.some(
          (l) => l.file === "src/zcall.rs" && /z_compress$/.test(l.targetName),
        ),
        "the cross-module call is a link",
      );
      // The narrowed guard's positive control moved to the glob crate (no
      // opaque macro): this crate's cfg_if!-style macro makes every name
      // here one an opaque item may shadow, so the route only confirms.
      const g = link("gated_ok::g_fn");
      assert.equal(
        g?.data?.toolchain?.selectionReason,
        "opaque-shadow",
        JSON.stringify(g?.data),
      );
      // Never the module e_width for the call e_width::e_width().
      const width = link("e_width::e_width");
      assert.notEqual(
        width?.targetSymbol?.kind,
        "module",
        JSON.stringify(width?.targetSymbol),
      );
      const counts = note(dump.report, "available").join;
      assert.ok(
        (counts["answer:trait-associated"] ?? 0) >= 1,
        JSON.stringify(counts),
      );
      assert.ok(
        dump.links.filter((l) => l.data?.toolchain?.selection === "seen")
          .length >= 3,
      );
    });
  },
);

// Fifth review: names defined more than once under cfg select between items
// the toolchain sees only one of (aliases, test doubles, function twins).
const SEL_CRATE = {
  "Cargo.toml":
    '[package]\nname = "sel"\nversion = "0.1.0"\nedition = "2021"\n\n[features]\ndefault = ["fast"]\nfast = []\n',
  "src/lib.rs": [
    "#![allow(dead_code, unused_imports)]",
    "",
    "// B1, feature form: type alias twins over always-compiled types",
    "pub struct FastB;",
    "impl FastB {",
    "    pub fn b_new() -> Self {",
    "        FastB",
    "    }",
    "    pub fn b_run(&self) -> u32 {",
    "        1",
    "    }",
    "}",
    "pub struct SlowB;",
    "impl SlowB {",
    "    pub fn b_new() -> Self {",
    "        SlowB",
    "    }",
    "    pub fn b_run(&self) -> u32 {",
    "        2",
    "    }",
    "}",
    '#[cfg(feature = "fast")]',
    "pub type Backend = FastB;",
    '#[cfg(not(feature = "fast"))]',
    "pub type Backend = SlowB;",
    "pub fn backend() -> u32 {",
    "    let b = Backend::b_new();",
    "    b.b_run()",
    "}",
    "",
    "// B1: a field typed by such an alias",
    "pub struct Holder {",
    "    inner: Backend,",
    "}",
    "pub fn held(h: &Holder) -> u32 {",
    "    h.inner.b_run()",
    "}",
    "",
    "// B1, platform form",
    "pub struct UnixS;",
    "impl UnixS {",
    "    pub fn s_open() -> Self {",
    "        UnixS",
    "    }",
    "}",
    "pub struct OtherS;",
    "impl OtherS {",
    "    pub fn s_open() -> Self {",
    "        OtherS",
    "    }",
    "}",
    "#[cfg(unix)]",
    "pub type Sys = UnixS;",
    "#[cfg(not(unix))]",
    "pub type Sys = OtherS;",
    "pub fn sys() -> Sys {",
    "    Sys::s_open()",
    "}",
    "",
    "// F1: a test double selected by cfg(test) on the use",
    "mod mdb;",
    "mod rdb;",
    "#[cfg(test)]",
    "use mdb::MockDb as Db;",
    "#[cfg(not(test))]",
    "use rdb::RealDb as Db;",
    "pub fn db() -> u32 {",
    "    Db::get_db()",
    "}",
    "",
    "// F2, feature form: function twins returning different types",
    "pub struct FastT;",
    "impl FastT {",
    "    pub fn run_t(&self) -> u32 {",
    "        1",
    "    }",
    "}",
    "pub struct SlowT;",
    "impl SlowT {",
    "    pub fn run_t(&self) -> u32 {",
    "        2",
    "    }",
    "}",
    '#[cfg(feature = "fast")]',
    "fn mk() -> FastT {",
    "    FastT",
    "}",
    '#[cfg(not(feature = "fast"))]',
    "fn mk() -> SlowT {",
    "    SlowT",
    "}",
    "pub fn made() -> u32 {",
    "    mk().run_t()",
    "}",
    "",
    "// F2, platform form",
    "pub struct UnixT;",
    "impl UnixT {",
    "    pub fn run_u(&self) -> u32 {",
    "        1",
    "    }",
    "}",
    "pub struct OtherT;",
    "impl OtherT {",
    "    pub fn run_u(&self) -> u32 {",
    "        2",
    "    }",
    "}",
    "#[cfg(unix)]",
    "fn mk2() -> UnixT {",
    "    UnixT",
    "}",
    "#[cfg(not(unix))]",
    "fn mk2() -> OtherT {",
    "    OtherT",
    "}",
    "pub fn made2() -> u32 {",
    "    mk2().run_u()",
    "}",
    "",
    "// Control: one definition under cfg(test) selects nothing",
    "pub struct Plain;",
    "impl Plain {",
    "    pub fn p_go() -> u32 {",
    "        7",
    "    }",
    "}",
    "#[cfg(test)]",
    "mod tests {",
    "    use super::Plain;",
    "    pub fn t_go() -> u32 {",
    "        Plain::p_go()",
    "    }",
    "}",
    "pub fn plain() -> u32 {",
    "    Plain::p_go()",
    "}",
    "",
    "mod extra;",
    "",
  ].join("\n"),
  "src/mdb.rs":
    "pub struct MockDb;\n\nimpl MockDb {\n    pub fn get_db() -> u32 {\n        1\n    }\n}\n",
  "src/rdb.rs":
    "pub struct RealDb;\n\nimpl RealDb {\n    pub fn get_db() -> u32 {\n        2\n    }\n}\n",
  "src/extra.rs": "pub fn extra() -> u32 {\n    crate::plain()\n}\n",
};

test(
  "real rust-analyzer, fifth review: a cfg-selected name (alias twins, a cfg(test) double, function twins) is decided for the active configuration and labelled seen",
  needsAnalyzer,
  async () => {
    await scratch(async (root) => {
      const project = join(root, "sel");
      writeProject(project, SEL_CRATE);
      const dump = await index(project, root, { environment: process.env });
      if (
        dump.state.state === "unavailable" &&
        /rust-src/.test(dump.state.reason)
      )
        return;
      assert.equal(dump.state.state, "used", JSON.stringify(dump.state));
      const all = (name) =>
        dump.links.filter(
          (l) => l.file === "src/lib.rs" && l.targetName === name,
        );
      const wrong = [];
      for (const [name, want] of [
        ["Backend::b_new", "impl FastB::b_new"],
        ["b.b_run", "impl FastB::b_run"],
        ["h.inner.b_run", "impl FastB::b_run"],
        ["Sys::s_open", "impl UnixS::s_open"],
        ["Db::get_db", "impl MockDb::get_db"],
        ["mk().run_t", "impl FastT::run_t"],
        ["mk2().run_u", "impl UnixT::run_u"],
      ]) {
        const links = all(name);
        if (!links.length) wrong.push(`${name}: no link`);
        for (const l of links)
          if (
            l.targetSymbol?.identity !== want ||
            l.data?.toolchain?.selection !== "seen"
          )
            wrong.push(
              `${name}: ${l.targetSymbol?.identity} ${l.data?.toolchain?.selection}`,
            );
      }
      // Every shape is checked before failing, so a run names them all.
      assert.deepEqual(wrong, []);
      // The control: the plain call and the one in cfg(test) code are
      // answered (or confirmed) by the route.
      for (const l of all("Plain::p_go"))
        assert.equal(
          l.resolution,
          "resolved",
          `Plain::p_go: ${JSON.stringify(l.data)}`,
        );
    });
  },
);

test(
  "real rust-analyzer, fifth review: an incremental re-index stores the same link rows as a cold index, byte for byte",
  needsAnalyzer,
  async () => {
    await scratch(async (root) => {
      const project = join(root, "sel");
      writeProject(project, SEL_CRATE);
      const run = async (path) => {
        const store = new SqliteGraphStore(path, "tc");
        try {
          const report = await indexProject(
            project,
            new LanguageRegistry([rust]),
            store,
            {
              toolchainDirectory: join(root, "toolchain"),
              environment: process.env,
              toolchains: { rust: true },
              signal: new AbortController().signal,
            },
          );
          return {
            state: toolchainState({ rust: true }, report.toolchains, () =>
              store.toolchainLinkCounts("rust"),
            ).rust,
            rows: new Map(
              store
                .links()
                .map((l) => [
                  l.id,
                  JSON.stringify([
                    l.file,
                    l.kind,
                    l.targetName,
                    l.range,
                    l.resolution,
                    l.targetId,
                    l.candidates,
                    l.data,
                  ]),
                ]),
            ),
          };
        } finally {
          store.close();
        }
      };
      const first = await run(join(root, "warm.sqlite"));
      if (
        first.state.state === "unavailable" &&
        /rust-src/.test(first.state.reason)
      )
        return;
      assert.equal(first.state.state, "used", JSON.stringify(first.state));
      // Edit another file than the one holding the withheld links.
      writeFileSync(
        join(project, "src/extra.rs"),
        SEL_CRATE["src/extra.rs"] +
          "\npub fn extra_two() -> u32 {\n    crate::plain()\n}\n",
      );
      const warm = await run(join(root, "warm.sqlite"));
      const cold = await run(join(root, "cold.sqlite"));
      assert.equal(warm.state.state, "used");
      assert.equal(cold.state.state, "used");
      assert.ok(
        [...cold.rows.values()].some((row) =>
          row.includes('"selection":"seen"'),
        ),
        "the rows hold recorded outcomes",
      );
      assert.equal(warm.rows.size, cold.rows.size);
      for (const [id, row] of cold.rows)
        assert.equal(warm.rows.get(id), row, id);
    });
  },
);

// ---------------------------------------------------------------- fifth review: stale outcomes, failures and the key

/** Every stored link row, whole data included, in stored key order. */
const rowsOf = (dump) =>
  new Map(
    dump.links.map((l) => [
      l.id,
      JSON.stringify([
        l.file,
        l.kind,
        l.targetName,
        l.range,
        l.resolution,
        l.targetId,
        l.candidates,
        l.data,
      ]),
    ]),
  );
const sameRows = (warm, cold) => {
  const a = rowsOf(warm),
    b = rowsOf(cold);
  assert.equal(a.size, b.size);
  for (const [id, row] of b) assert.equal(a.get(id), row, id);
};

test("fifth review: an edit that makes the route partial leaves no earlier outcome; the rows equal a cold index", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, GATES);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      metadata: metadata(),
    });
    const first = await index(project, root, {
      environment: environment(tools),
      store: "warm.sqlite",
    });
    assert.equal(first.state.state, "used");
    assert.ok(
      first.links.some((l) => l.data?.toolchain?.selection === "seen"),
      "the used index records a label",
    );
    // cargo metadata now fails offline (partial), and a Rust file changes.
    fakeToolchain(join(root, "tools"), { scip, metadata: null });
    writeFileSync(
      join(project, "src/a.rs"),
      GATES["src/a.rs"] + "\npub fn added() {}\n",
    );
    const warm = await index(project, root, {
      environment: environment(tools),
      store: "warm.sqlite",
    });
    const cold = await index(project, root, {
      environment: environment(tools),
      store: "cold.sqlite",
    });
    assert.equal(warm.state.state, "partial");
    assert.equal(cold.state.state, "partial");
    assert.equal(
      warm.links.some((l) => l.data?.toolchainOutcome || l.data?.toolchain),
      false,
      "no record or outcome survives",
    );
    sameRows(warm, cold);
  });
});

test("fifth review: turning the route off leaves no outcome or record; the rows equal a cold index without it", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, GATES);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      metadata: metadata(),
    });
    const on = await index(project, root, {
      environment: environment(tools),
      store: "warm.sqlite",
    });
    assert.equal(on.state.state, "used");
    assert.ok(on.links.some((l) => l.data?.toolchain));
    const off = await index(project, root, {
      environment: environment(tools),
      store: "warm.sqlite",
      toolchains: null,
    });
    const cold = await index(project, root, {
      environment: environment(tools),
      store: "cold.sqlite",
      toolchains: null,
    });
    assert.equal(
      off.links.some((l) => l.data?.toolchainOutcome || l.data?.toolchain),
      false,
    );
    sameRows(off, cold);
  });
});

/**
 * Index once and query three times through the graph command, trusted, with
 * the fake toolchain first on PATH and a crate cache of its own. Returns
 * each answer's sync mode and the count of `rust-analyzer scip` runs after
 * each step.
 */
async function withTrustedTools(root, behaviour, setup, use) {
  const project = join(root, "project");
  writeProject(project, GATES);
  setup?.(project);
  const scip = join(root, "answer.scip");
  writeFileSync(scip, behaviour.scipBytes ?? gateScip());
  const { scipBytes: _scipBytes, ...fakeBehaviour } = behaviour;
  const tools = fakeToolchain(join(root, "tools"), {
    scip,
    metadata: metadata(),
    ...fakeBehaviour,
  });
  await initializeWorkspace(project, undefined, { trust: "trusted" });
  const file = trustFile();
  const answers = JSON.parse(readFileSync(file, "utf8"));
  answers.checkouts[realpathSync(project)].toolchain = {
    go: false,
    rust: true,
  };
  writeFileSync(file, JSON.stringify(answers));
  const saved = {
    PATH: process.env.PATH,
    CARGO_HOME: process.env.CARGO_HOME,
  };
  process.env.PATH = `${dirname(tools.runs)}${delimiter}${saved.PATH}`;
  process.env.CARGO_HOME = join(root, "cargo-home");
  mkdirSync(process.env.CARGO_HOME, { recursive: true });
  try {
    return await use(project, tools);
  } finally {
    process.env.PATH = saved.PATH;
    if (saved.CARGO_HOME === undefined) delete process.env.CARGO_HOME;
    else process.env.CARGO_HOME = saved.CARGO_HOME;
  }
}

async function failingRoute(root, behaviour, { setup, controls, edit } = {}) {
  return withTrustedTools(root, behaviour, setup, async (project, tools) => {
    const steps = [];
    const indexing = executeGraph({ command: "index", root: project });
    if (controls) await controls(tools, indexing);
    const first = await indexing;
    steps.push([first.sync.mode, first.toolchain.rust?.state, runs(tools)]);
    for (let i = 0; i < 3; i++) {
      const answer = await executeGraph({
        command: "search",
        args: ["g"],
        root: project,
      });
      steps.push([answer.sync.mode, answer.toolchain.rust?.state, runs(tools)]);
    }
    if (edit) {
      edit(project);
      const answer = await executeGraph({
        command: "search",
        args: ["g"],
        root: project,
      });
      steps.push([answer.sync.mode, answer.toolchain.rust?.state, runs(tools)]);
    }
    return { steps, reason: first.toolchain.rust?.reason };
  });
}

test("C-43 source-first: removing all Rust source deactivates its route and never serves old toolchain facts", async () => {
  await scratch(async (root) => {
    await withTrustedTools(root, {}, undefined, async (project, tools) => {
      const first = await executeGraph({ command: "index", root: project });
      assert.equal(first.toolchain.rust.state, "used");
      assert.equal(runs(tools), 1);
      const before = readFileSync(tools.processCalls, "utf8");
      await rm(join(project, "src"), { recursive: true });
      // A Go-only checkout with Go explicitly off has no active route.
      writeFileSync(join(project, "main.go"), "package main\nfunc main() {}\n");
      const query = { command: "search", args: ["caller"], root: project };
      const old = await executeGraph({ ...query, noSync: true });
      assert.equal(old.toolchain, undefined);
      assert.equal(old.sync.complete, false);
      assert.equal(old.data, null);
      assert.ok(
        old.warnings.some((w) => w.code === "rust-toolchain-rows-stale"),
      );
      for (let i = 0; i < 2; i++) {
        const current = await executeGraph(query);
        assert.equal(current.toolchain, undefined);
        assert.equal(current.sync.complete, true);
        assert.deepEqual(current.data.matches, []);
        assert.equal(current.modules.find((m) => m.id === "rust").files, 0);
      }
      const store = new SqliteGraphStore(storagePath(project, "graph"));
      try {
        assert.deepEqual(store.moduleLinks("rust"), []);
        assert.equal(
          store.findSymbols().some((s) => s.module === "rust"),
          false,
        );
        assert.equal(
          store
            .links()
            .some((l) => l.data?.toolchain || l.data?.toolchainLibrary),
          false,
        );
      } finally {
        store.close();
      }
      assert.equal(readFileSync(tools.processCalls, "utf8"), before);
    });
  });
});

test("C-43 source-first: changed inputs publish current source rows, and only an explicit index restores Rust answers", async () => {
  await scratch(async (root) => {
    await withTrustedTools(
      root,
      {
        scipBytes: gateScip([GO], {
          run: "rust-analyzer cargo core 1.98.1 mem/swap().",
        }),
      },
      undefined,
      async (project, tools) => {
        const run = (command, args, noSync) =>
          executeGraph({ command, args, noSync, root: project });
        const launches = () =>
          readFileSync(tools.analyzerCalls, "utf8").trim().split("\n");
        const processes = () => readFileSync(tools.processCalls, "utf8");
        const coldLaunches = ["--version", "scip", "diagnostics"];
        const stored = () => {
          const store = new SqliteGraphStore(
            storagePath(project, "graph"),
            undefined,
            { readOnly: true },
          );
          try {
            return {
              projectId: store.projectId,
              links: store.moduleLinks("rust"),
            };
          } finally {
            store.close();
          }
        };
        const expectUpgrades = () => {
          const { links } = stored();
          assert.ok(links.some((link) => link.data?.toolchain?.routeOff));
          assert.ok(
            links.some((link) => link.data?.toolchainLibrary?.routeOff),
          );
        };
        let sourceStores = 0;
        const expectSourceRows = async () => {
          const { projectId, links } = stored();
          const off = new SqliteGraphStore(
            join(root, `source-only-${++sourceStores}.sqlite`),
            projectId,
          );
          try {
            await indexProject(project, new LanguageRegistry([rust]), off, {
              excludeDirectories: [".pymtheg"],
            });
            assert.deepEqual(links, off.moduleLinks("rust"));
          } finally {
            off.close();
          }
        };

        assert.equal((await run("index")).toolchain.rust.state, "used");
        expectUpgrades();
        assert.deepEqual(launches(), coldLaunches);
        const coldProcesses = processes();

        const edited =
          GATES["src/lib.rs"] + "\npub fn edited() { a::helper(); }\n";
        writeFileSync(join(project, "src/lib.rs"), edited);
        const historical = await run("callees", ["caller"], true);
        assert.equal(historical.toolchain.rust.state, "stale");
        assert.equal(historical.data, null);
        assert.equal(historical.exitCode, 2);
        assert.deepEqual(launches(), coldLaunches);
        assert.equal(processes(), coldProcesses);

        const source = await run("index");
        assert.equal(source.sync.complete, true);
        assert.equal(source.toolchain.rust.state, "stale");
        assert.match(
          formatGraph(source),
          /Toolchain rust: stale .*Run graph index/,
        );
        assert.deepEqual(launches(), coldLaunches);
        await expectSourceRows();
        const editedAnswer = await run("callees", ["edited"]);
        assert.equal(editedAnswer.sync.mode, "unchanged");
        assert.equal(editedAnswer.toolchain.rust.state, "stale");
        assert.ok(JSON.stringify(editedAnswer.data).includes("helper"));
        assert.deepEqual(launches(), coldLaunches);

        editRust(project);
        const anotherEdit = await run("search", ["edited"]);
        assert.equal(anotherEdit.sync.mode, "updated");
        assert.equal(anotherEdit.toolchain.rust.state, "stale");
        assert.deepEqual(launches(), coldLaunches);
        assert.equal(processes(), coldProcesses);
        await expectSourceRows();

        assert.equal((await run("index")).toolchain.rust.state, "used");
        expectUpgrades();
        assert.deepEqual(launches(), [...coldLaunches, ...coldLaunches]);
        const refreshedProcesses = processes();

        // The Cargo home is outside the checkout and the command inventory.
        writeFileSync(
          join(process.env.CARGO_HOME, "config.toml"),
          "[build]\n# edited outside the checkout\n",
        );
        const external = await run("callees", ["caller"]);
        assert.equal(external.sync.mode, "updated");
        assert.equal(external.sync.complete, true);
        assert.deepEqual(external.staleFiles, []);
        assert.equal(external.toolchain.rust.state, "stale");
        assert.deepEqual(launches(), [...coldLaunches, ...coldLaunches]);
        assert.equal(processes(), refreshedProcesses);
        await expectSourceRows();

        assert.equal((await run("index")).toolchain.rust.state, "used");
        expectUpgrades();
        assert.deepEqual(launches(), [
          ...coldLaunches,
          ...coldLaunches,
          ...coldLaunches,
        ]);
        const beforeReuse = processes();
        let chunks = 0;
        setRunControls({
          cacheRead: () => {
            chunks++;
          },
        });
        try {
          assert.equal((await run("index")).toolchain.rust.cached, true);
        } finally {
          setRunControls({});
        }
        assert.equal(chunks, 1, "the small SCIP payload is verified once");
        assert.equal(processes(), beforeReuse);
        assert.deepEqual(launches(), [
          ...coldLaunches,
          ...coldLaunches,
          ...coldLaunches,
        ]);

        const settings = join(project, ".pymtheg/settings.json");
        const config = JSON.parse(readFileSync(settings, "utf8"));
        config.graph = { ...config.graph, toolchain: { rust: false } };
        writeFileSync(settings, JSON.stringify(config));
        writeFileSync(
          join(project, "src/b.rs"),
          GATES["src/b.rs"] + "\npub fn disabled() {}\n",
        );
        const disabled = await run("search", ["disabled"]);
        assert.equal(disabled.toolchain, undefined);
        assert.equal(disabled.sync.complete, true);
        assert.deepEqual(launches(), [
          ...coldLaunches,
          ...coldLaunches,
          ...coldLaunches,
        ]);
        await expectSourceRows();
      },
    );
  });
});

const extractedManifest =
  "@ROOT@/../cargo-home/registry/src/test/dependency-0.1.0/Cargo.toml";
for (const [name, behaviour, setup] of [
  [
    "workspace root membership",
    {},
    (project) =>
      writeFileSync(
        join(project, "Cargo.toml"),
        GATES["Cargo.toml"] + '\n[workspace]\nmembers = ["."]\n',
      ),
  ],
  [
    "registry extraction",
    {
      extractedManifest,
      metadata: metadata({
        packages: [
          {
            id: "dependency 0.1.0",
            name: "dependency",
            version: "0.1.0",
            manifest_path: extractedManifest,
            targets: [],
          },
        ],
      }),
    },
    undefined,
  ],
]) {
  test(`Rust ${name} preserves trusted answers on an unchanged index`, async () => {
    await scratch(async (root) => {
      await withTrustedTools(root, behaviour, setup, async (project, tools) => {
        const request = { command: "index", root: project };
        const first = await executeGraph(request);
        assert.equal(first.toolchain.rust.state, "used");
        assert.ok(first.toolchain.rust.upgradedLinks > 0);
        const processes = readFileSync(tools.processCalls, "utf8");
        const second = await executeGraph(request);
        assert.equal(second.toolchain.rust.state, "used");
        assert.equal(second.toolchain.rust.cached, true);
        assert.deepEqual(second.counts, first.counts);
        assert.equal(readFileSync(tools.processCalls, "utf8"), processes);
      });
    });
  });
}

test("a changed cached Cargo Git ref withdraws warm Rust answers without launching tools", async () => {
  await scratch(async (root) => {
    await withTrustedTools(
      root,
      {},
      (project) =>
        writeFileSync(
          join(project, "Cargo.toml"),
          GATES["Cargo.toml"] +
            '\n[dependencies]\ndependency = { git = "https://example.invalid/dependency", branch = "main" }\n',
        ),
      async (project, tools) => {
        await rm(join(project, "Cargo.lock"));
        const database = join(
          process.env.CARGO_HOME,
          "git/db/dependency-cache",
        );
        const ref = join(database, "refs/remotes/origin/main");
        mkdirSync(dirname(ref), { recursive: true });
        writeFileSync(ref, `${"a".repeat(40)}\n`);
        const request = { command: "index", root: project };
        assert.equal(
          (await executeGraph(request)).toolchain.rust.state,
          "used",
        );
        const warm = await executeGraph(request);
        assert.equal(warm.toolchain.rust.state, "used");
        assert.equal(warm.toolchain.rust.cached, true);
        const processes = readFileSync(tools.processCalls, "utf8");
        writeFileSync(ref, `${"b".repeat(40)}\n`);
        const result = await executeGraph({
          command: "search",
          args: ["caller"],
          root: project,
        });
        assert.equal(result.toolchain.rust.state, "stale");
        assert.equal(result.sync.complete, true);
        assert.equal(readFileSync(tools.processCalls, "utf8"), processes);
      },
    );
  });
});

test("a Cargo Git ref change during indexing prevents publishing toolchain answers", async () => {
  await scratch(async (root) => {
    const ref = join(
      root,
      "cargo-home/git/db/dependency-cache/refs/heads/main",
    );
    mkdirSync(dirname(ref), { recursive: true });
    writeFileSync(ref, `${"a".repeat(40)}\n`);
    await withTrustedTools(
      root,
      { changeGitRef: ref },
      undefined,
      async (project, tools) => {
        const request = { command: "index", root: project };
        const changed = await executeGraph(request);
        assert.equal(changed.toolchain.rust.state, "unavailable");
        assert.match(changed.toolchain.rust.reason, /Cargo cache changed/);
        assert.equal(runs(tools), 1);
        // A subsequent run sees stable inputs and can publish a reusable index.
        const stable = await executeGraph(request);
        assert.equal(stable.toolchain.rust.state, "used");
        assert.equal(runs(tools), 2);
        const warm = await executeGraph(request);
        assert.equal(warm.toolchain.rust.state, "used");
        assert.equal(warm.toolchain.rust.cached, true);
        assert.equal(runs(tools), 2);
      },
    );
  });
});

test("C-43 source-first: cancelling an edit before resolution preserves the pending refresh", async () => {
  await scratch(async (root) => {
    await withTrustedTools(root, {}, undefined, async (project, tools) => {
      const indexRequest = { command: "index", root: project };
      assert.equal(
        (await executeGraph(indexRequest)).toolchain.rust.state,
        "used",
      );
      const coldLaunches = readFileSync(tools.processCalls, "utf8");
      editRust(project);
      const controller = new AbortController();
      const reason = new Error("cancel at Rust resolution");
      await assert.rejects(
        executeGraph(indexRequest, {
          signal: controller.signal,
          progress: (event) => {
            if (event.phase === "resolve" && event.module === "rust")
              controller.abort(reason);
          },
        }),
        (error) => error === reason,
      );
      const status = await executeGraph({ command: "status", root: project });
      assert.equal(status.sync.complete, false);
      assert.equal(status.toolchain.rust.state, "stale");
      const recovered = await executeGraph({
        command: "search",
        args: ["edited"],
        root: project,
      });
      assert.equal(recovered.sync.complete, true);
      assert.equal(recovered.toolchain.rust.state, "stale");
      assert.equal(readFileSync(tools.processCalls, "utf8"), coldLaunches);
      assert.equal(
        (await executeGraph(indexRequest)).toolchain.rust.state,
        "used",
      );
      assert.equal(runs(tools), 2);
    });
  });
});

test("C-43 source-first: an old used completion without probe data refreshes in two steps", async () => {
  await scratch(async (root) => {
    await withTrustedTools(root, {}, undefined, async (project, tools) => {
      const request = { command: "index", root: project };
      assert.equal((await executeGraph(request)).toolchain.rust.state, "used");
      const coldProcesses = readFileSync(tools.processCalls, "utf8");
      const store = new SqliteGraphStore(storagePath(project, "graph"));
      try {
        const checkpoint = store.graphCommandState();
        assert.ok(checkpoint.toolchain.rust.rustProbe);
        delete checkpoint.toolchain.rust.rustProbe;
        assert.equal(store.completeGraphCommandState(checkpoint), true);
      } finally {
        store.close();
      }
      const source = await executeGraph({
        command: "callees",
        args: ["caller"],
        root: project,
      });
      assert.equal(source.sync.complete, true);
      assert.equal(source.toolchain.rust.state, "stale");
      assert.equal(readFileSync(tools.processCalls, "utf8"), coldProcesses);
      assert.equal((await executeGraph(request)).toolchain.rust.state, "used");
    });
  });
});
const editRust = (project) =>
  writeFileSync(
    join(project, "src/a.rs"),
    GATES["src/a.rs"] + "\npub fn edited() {}\n",
  );

for (const [name, behaviour, reason, options] of [
  ["rust-analyzer scip exits 1", { scipExit: 1 }, /^rust-analyzer exited 1/],
  [
    "rust-analyzer writes an unreadable index",
    { garbage: true },
    /^rust-analyzer's index cannot be read/,
  ],
  [
    "rust-analyzer's output is over the limit",
    { noise: 4096 },
    /^rust-analyzer /,
    { limits: { outputLimit: 1024 } },
  ],
]) {
  test(`fifth review: after a failure (${name}) an unchanged checkout is current: one run, then queries are unchanged; an edit runs it again`, async () => {
    if (options?.limits) setRunControls(options.limits);
    try {
      await scratch(async (root) => {
        const { steps, reason: why } = await failingRoute(root, behaviour, {
          edit: editRust,
        });
        assert.match(why, reason);
        assert.deepEqual(steps, [
          ["index", "unavailable", 1],
          ["unchanged", "unavailable", 1],
          ["unchanged", "unavailable", 1],
          ["unchanged", "unavailable", 1],
          ["updated", "unavailable", 2],
        ]);
      });
    } finally {
      setRunControls({});
    }
  });
}

test("fifth review: after a timeout (a controlled clock) an unchanged checkout is current: queries do not run rust-analyzer again", async () => {
  const clock = controlledClock();
  const LIMIT = 654321;
  setRunControls({
    clock: {
      schedule: (cb, ms) =>
        ms === LIMIT ? clock.schedule(cb, ms) : setTimeout(cb, ms),
      cancel: (h) =>
        typeof h === "number" ? clock.cancel(h) : clearTimeout(h),
    },
    limitMs: LIMIT,
  });
  try {
    await scratch(async (root) => {
      const { steps, reason } = await failingRoute(
        root,
        { hang: true },
        {
          controls: async (tools, indexing) => {
            await ready(tools.ready, indexing);
            assert.equal(clock.fireNext(), LIMIT);
            // A later run would no longer hang, so one that should not
            // happen finishes and is counted instead of blocking the test.
            writeFileSync(
              join(dirname(tools.runs), "behaviour.json"),
              JSON.stringify({ ...tools, hang: false }),
            );
          },
        },
      );
      assert.match(reason, /^rust-analyzer timed_out/);
      assert.deepEqual(steps, [
        ["index", "unavailable", 1],
        ["unchanged", "unavailable", 1],
        ["unchanged", "unavailable", 1],
        ["unchanged", "unavailable", 1],
      ]);
    });
  } finally {
    setRunControls({});
  }
});

for (const [name, setup, reason] of [
  [
    "a rust-project.json",
    (project) => writeFileSync(join(project, "rust-project.json"), "{}"),
    /rust-project\.json/,
  ],
  [
    "a list of build targets",
    (project) => {
      mkdirSync(join(project, ".cargo"), { recursive: true });
      writeFileSync(
        join(project, ".cargo/config.toml"),
        '[build]\ntarget = ["x86_64-unknown-linux-gnu", "aarch64-unknown-linux-gnu"]\n',
      );
    },
    /more than one build target/,
  ],
]) {
  test(`fifth review: ${name} is found by the warm key as by the run: queries are unchanged and rust-analyzer never runs`, async () => {
    await scratch(async (root) => {
      const { steps, reason: why } = await failingRoute(root, {}, { setup });
      assert.match(why, reason);
      assert.deepEqual(steps, [
        ["index", "unavailable", 0],
        ["unchanged", "unavailable", 0],
        ["unchanged", "unavailable", 0],
        ["unchanged", "unavailable", 0],
      ]);
    });
  });
}

test("fifth review: the Cargo configuration outside the project is in the key; changing its build target re-runs, never serves the old index", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, GATES);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      metadata: metadata(),
    });
    // The user's crate cache and configuration (CARGO_HOME).
    const home = join(dirname(tools.runs), "cargo-home");
    const first = await index(project, root, {
      environment: environment(tools),
    });
    assert.equal(first.state.state, "used");
    const again = await index(project, root, {
      environment: environment(tools),
    });
    assert.equal(note(again.report, "available").cached, true);
    assert.equal(runs(tools), 1);
    // The user's Cargo configuration now names a build target.
    mkdirSync(home, { recursive: true });
    writeFileSync(
      join(home, "config.toml"),
      '[build]\ntarget = "aarch64-unknown-linux-gnu"\n',
    );
    const changed = await index(project, root, {
      environment: environment(tools),
    });
    assert.equal(note(changed.report, "available").cached, false);
    assert.equal(
      note(changed.report, "available").target,
      "aarch64-unknown-linux-gnu",
    );
    assert.equal(runs(tools), 2);
    // A value the route does not read itself (cfg flags), same target: the
    // run reads it, so it is in the key too.
    writeFileSync(
      join(home, "config.toml"),
      '[build]\ntarget = "aarch64-unknown-linux-gnu"\nrustflags = ["--cfg", "fast_path"]\n',
    );
    const flagged = await index(project, root, {
      environment: environment(tools),
    });
    assert.equal(note(flagged.report, "available").cached, false);
    assert.equal(runs(tools), 3);
    // Nothing of the file is stored or reported but its effect.
    assert.equal(
      JSON.stringify(changed.report).includes(home),
      false,
      "the configuration's path is not reported",
    );
  });
});

// Sixth review: selections inside `cfg_if!` (opaque to source-only), glob
// twins of gated modules, method twins in one impl, and static twins.
const CFG_IF = [
  "macro_rules! cfg_if {",
  "    (if #[cfg($m:meta)] { $($i:item)* } else { $($e:item)* }) => {",
  "        $(#[cfg($m)] $i)*",
  "        $(#[cfg(not($m))] $e)*",
  "    };",
  "}",
].join("\n");
const SIXTH_CRATE = {
  "Cargo.toml":
    '[package]\nname = "sixth"\nversion = "0.1.0"\nedition = "2021"\n\n[features]\ndefault = ["fast"]\nfast = []\nasm = []\n',
  "src/lib.rs": [
    "#![allow(dead_code, unused_imports)]",
    CFG_IF,
    "",
    "// 1. a use twin inside cfg_if!",
    "mod a_fast;",
    "mod a_slow;",
    "cfg_if! {",
    '    if #[cfg(feature = "fast")] {',
    "        pub use a_fast::AEngine;",
    "    } else {",
    "        pub use a_slow::AEngine;",
    "    }",
    "}",
    "pub fn a1b(e: &AEngine) -> u32 {",
    "    e.a_go()",
    "}",
    "",
    "// 1. an alias twin inside cfg_if!",
    "pub struct BFast;",
    "impl BFast {",
    "    pub fn b_go(&self) -> u32 {",
    "        1",
    "    }",
    "}",
    "pub struct BSlow;",
    "impl BSlow {",
    "    pub fn b_go(&self) -> u32 {",
    "        2",
    "    }",
    "}",
    "cfg_if! {",
    '    if #[cfg(feature = "fast")] {',
    "        pub type BBackend = BFast;",
    "    } else {",
    "        pub type BBackend = BSlow;",
    "    }",
    "}",
    "pub fn b1(x: &BBackend) -> u32 {",
    "    x.b_go()",
    "}",
    "",
    "// 1. rav1e's shape: a glob inside cfg_if! beside an ungated fallback",
    "pub mod rust {",
    "    pub fn ft() -> u32 {",
    "        1",
    "    }",
    "}",
    '#[cfg(feature = "asm")]',
    "mod asmx {",
    "    pub fn ft() -> u32 {",
    "        2",
    "    }",
    "}",
    "cfg_if! {",
    '    if #[cfg(feature = "asm")] {',
    "        pub use asmx::*;",
    "    } else {",
    "        pub use self::rust::*;",
    "    }",
    "}",
    "pub fn call_ft() -> u32 {",
    "    ft()",
    "}",
    "",
    "// 2. glob twins of gated modules (the std/mio sys/mod.rs shape)",
    "#[cfg(unix)]",
    "mod gu;",
    "#[cfg(unix)]",
    "pub use gu::*;",
    "#[cfg(not(unix))]",
    "mod gw;",
    "#[cfg(not(unix))]",
    "pub use gw::*;",
    "pub fn g1() -> u32 {",
    "    g_thing()",
    "}",
    "",
    "// 3. method twins in one impl block",
    "pub struct CFast;",
    "impl CFast {",
    "    pub fn c_go(&self) -> u32 {",
    "        1",
    "    }",
    "}",
    "pub struct CSlow;",
    "impl CSlow {",
    "    pub fn c_go(&self) -> u32 {",
    "        2",
    "    }",
    "}",
    "pub struct H;",
    "impl H {",
    '    #[cfg(feature = "fast")]',
    "    pub fn c_backend(&self) -> CFast {",
    "        CFast",
    "    }",
    '    #[cfg(not(feature = "fast"))]',
    "    pub fn c_backend(&self) -> CSlow {",
    "        CSlow",
    "    }",
    "}",
    "pub fn c1(h: &H) -> u32 {",
    "    h.c_backend().c_go()",
    "}",
    "",
    "// 3. static twins of different types",
    "pub struct DFast;",
    "impl DFast {",
    "    pub fn d_go(&self) -> u32 {",
    "        1",
    "    }",
    "}",
    "pub struct DSlow;",
    "impl DSlow {",
    "    pub fn d_go(&self) -> u32 {",
    "        2",
    "    }",
    "}",
    '#[cfg(feature = "fast")]',
    "static D_IMPL: DFast = DFast;",
    '#[cfg(not(feature = "fast"))]',
    "static D_IMPL: DSlow = DSlow;",
    "pub fn d1() -> u32 {",
    "    D_IMPL.d_go()",
    "}",
    "",
  ].join("\n"),
  "src/a_fast.rs":
    "pub struct AEngine;\n\nimpl AEngine {\n    pub fn a_go(&self) -> u32 {\n        1\n    }\n}\n",
  "src/a_slow.rs":
    "pub struct AEngine;\n\nimpl AEngine {\n    pub fn a_go(&self) -> u32 {\n        2\n    }\n}\n",
  "src/gu.rs": "pub fn g_thing() -> u32 {\n    1\n}\n",
  "src/gw.rs": "pub fn g_thing() -> u32 {\n    2\n}\n",
};

test(
  "real rust-analyzer, sixth review: selections inside cfg_if!, glob twins of gated modules, method twins and static twins are decided for the active configuration and labelled seen",
  needsAnalyzer,
  async () => {
    await scratch(async (root) => {
      const project = join(root, "sixth");
      writeProject(project, SIXTH_CRATE);
      const dump = await index(project, root, { environment: process.env });
      if (
        dump.state.state === "unavailable" &&
        /rust-src/.test(dump.state.reason)
      )
        return;
      assert.equal(dump.state.state, "used", JSON.stringify(dump.state));
      const wrong = [];
      for (const name of [
        "AEngine",
        "e.a_go",
        "BBackend",
        "x.b_go",
        "ft",
        "g_thing",
        "h.c_backend().c_go",
        "D_IMPL.d_go",
      ]) {
        const links = dump.links.filter(
          (l) =>
            l.file === "src/lib.rs" &&
            l.targetName === name &&
            l.kind !== "contains",
        );
        if (!links.length) wrong.push(`${name}: no link`);
        // D17 clarified: decided for this configuration (fast, unix, no asm),
        // labelled as having met a selection.
        for (const l of links)
          if (
            l.data?.toolchain &&
            l.data.toolchain.from !== "definite" &&
            l.data.toolchain.selection !== "seen"
          )
            wrong.push(
              `${name}: ${l.targetSymbol?.file ?? ""}#${l.targetSymbol?.identity ?? ""} ${l.data.toolchain.selection}`,
            );
        const want = {
          AEngine: "src/a_fast.rs#",
          "e.a_go": "src/a_fast.rs#",
          "x.b_go": "#impl BFast::b_go",
          ft: "#rust::ft",
          g_thing: "src/gu.rs#",
          "h.c_backend().c_go": "#impl CFast::c_go",
          "D_IMPL.d_go": "#impl DFast::d_go",
        }[name];
        for (const l of links)
          if (
            want &&
            l.data?.toolchain &&
            !`${l.targetSymbol?.file}#${l.targetSymbol?.identity}`.includes(
              want,
            )
          )
            wrong.push(`${name}: wrong for this configuration`);
      }
      // Every shape is checked before failing, so a run names them all.
      assert.deepEqual(wrong, []);
    });
  },
);

// Sixth review, item 2: glob twins of gated modules with no opaque macro in
// the crate (the std/mio sys/mod.rs shape). Only the conditional-candidate
// rule keeps these sets from being narrowed.
const GLOB_CRATE = {
  "Cargo.toml":
    '[package]\nname = "globs"\nversion = "0.1.0"\nedition = "2021"\n',
  "src/lib.rs": [
    "#![allow(dead_code, unused_imports)]",
    "#[cfg(unix)]",
    "mod gu;",
    "#[cfg(unix)]",
    "pub use gu::*;",
    "#[cfg(not(unix))]",
    "mod gw;",
    "#[cfg(not(unix))]",
    "pub use gw::*;",
    "mod user;",
    "// Sixth review A: one name in two namespaces (cortex-m-rt's exception)",
    "pub mod rtm;",
    "// The narrowed guard: a module under cfg with no twin is answered",
    '#[cfg(not(feature = "never"))]',
    "mod gated_ok;",
    "pub fn g2() -> u32 {",
    "    gated_ok::g_fn()",
    "}",
    "pub fn plain_fn() -> u32 {",
    "    3",
    "}",
    "pub fn g3() -> u32 {",
    "    crate::plain_fn()",
    "}",
    "pub fn g1() -> u32 {",
    "    let s = GSys::open();",
    "    g_thing() + s.g_run()",
    "}",
    "",
  ].join("\n"),
  "src/gu.rs":
    "pub fn g_thing() -> u32 {\n    1\n}\n\npub struct GSys;\n\nimpl GSys {\n    pub fn open() -> Self {\n        GSys\n    }\n    pub fn g_run(&self) -> u32 {\n        1\n    }\n}\n",
  "src/gw.rs":
    "pub fn g_thing() -> u32 {\n    2\n}\n\npub struct GSys;\n\nimpl GSys {\n    pub fn open() -> Self {\n        GSys\n    }\n    pub fn g_run(&self) -> u32 {\n        2\n    }\n}\n",
  "src/user.rs":
    "use crate::*;\nuse crate::rtm::exception;\n\npub fn u() -> u32 {\n    let s = crate::GSys::open();\n    exception();\n    crate::g_thing() + s.g_run()\n}\n",
  "src/gated_ok.rs": "pub fn g_fn() -> u32 {\n    1\n}\n",
  "src/rtm.rs":
    "pub enum Exception {\n    A,\n}\n\npub use self::Exception as exception;\n\npub fn exception() {}\n",
};

test(
  "real rust-analyzer, sixth review: glob twins of gated modules (no opaque macro) are decided for the active configuration and labelled; an import of a two-namespace name is withheld",
  needsAnalyzer,
  async () => {
    await scratch(async (root) => {
      const project = join(root, "globs");
      writeProject(project, GLOB_CRATE);
      const dump = await index(project, root, { environment: process.env });
      if (
        dump.state.state === "unavailable" &&
        /rust-src/.test(dump.state.reason)
      )
        return;
      assert.equal(dump.state.state, "used", JSON.stringify(dump.state));
      const sites = dump.links.filter(
        (l) =>
          ["src/lib.rs", "src/user.rs"].includes(l.file) &&
          /g_thing|GSys|g_run/.test(l.targetName) &&
          l.kind !== "contains",
      );
      assert.ok(sites.length >= 6, `the sites are links: ${sites.length}`);
      const wrongSites = sites
        .filter(
          (l) =>
            l.data?.toolchain &&
            l.data.toolchain.from !== "definite" &&
            (l.data.toolchain.selection !== "seen" ||
              l.targetSymbol?.file !== "src/gu.rs"),
        )
        .map((l) => `${l.file} ${l.targetName}: ${l.targetSymbol?.file ?? ""}`);
      assert.deepEqual(wrongSites, []);
      // Design B: a module under any cfg is a selection, twin or not.
      const gatedModule = dump.links.find(
        (l) => l.file === "src/lib.rs" && l.targetName === "gated_ok::g_fn",
      );
      assert.equal(
        gatedModule?.data?.toolchain?.selectionReason,
        "selected-binding",
        JSON.stringify(gatedModule?.data),
      );
      // The positive control: a path through ungated bindings is decided.
      const control = dump.links.find(
        (l) => l.file === "src/lib.rs" && l.targetName === "crate::plain_fn",
      );
      assert.equal(
        control?.data?.toolchain?.selection,
        "none-seen",
        JSON.stringify(control?.data),
      );
      // A: the import of a name bound in two namespaces is not decided.
      const [imported] = dump.links.filter(
        (l) =>
          l.file === "src/user.rs" &&
          l.kind === "imports" &&
          l.targetName === "crate::rtm::exception",
      );
      assert.ok(imported, "the import is a link");
      assert.equal(
        imported.data?.toolchainOutcome,
        "withheld:import-namespaces",
        JSON.stringify(imported.data),
      );
    });
  },
);

test("sixth review D: only a readable index is cached; a bad index is never kept, and a damaged cached pair is run again once", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, GATES);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    const dir = join(root, "tools");
    const tools = fakeToolchain(dir, {
      scip,
      metadata: metadata(),
      garbage: true,
    });
    const cached = () =>
      readdirSync(join(root, "toolchain", "rust")).filter((n) =>
        /^scip-[0-9a-f]+\.scip$/.test(n),
      );
    const bad = await index(project, root, { environment: environment(tools) });
    assert.equal(bad.state.state, "unavailable");
    assert.match(bad.state.reason, /index cannot be read/);
    assert.deepEqual(cached(), [], "a bad index is not cached");
    // The next explicit index runs again and recovers.
    fakeToolchain(dir, { scip, metadata: metadata() });
    const good = await index(project, root, {
      environment: environment(tools),
    });
    assert.equal(good.state.state, "used", JSON.stringify(good.state));
    assert.equal(runs(tools), 2);
    assert.equal(cached().length, 1);
    // A cached pair damaged on disk is discarded and run again.
    writeFileSync(join(root, "toolchain", "rust", cached()[0]), "damaged");
    const again = await index(project, root, {
      environment: environment(tools),
    });
    assert.equal(again.state.state, "used", JSON.stringify(again.state));
    assert.equal(note(again.report, "available").cached, false);
    assert.equal(runs(tools), 3);
  });
});

test("sixth review E: a path dependency change outside the checkout makes the next query source-only", async () => {
  await scratch(async (root) => {
    const outside = join(root, "outside-dep");
    const { steps } = await failingRoute(
      root,
      {},
      {
        setup: (project) =>
          writeFileSync(
            join(project, "Cargo.toml"),
            GATES["Cargo.toml"] +
              `\n[dependencies]\ndep = { path = ${JSON.stringify(outside)} }\n`,
          ),
        edit: () => {
          mkdirSync(join(outside, "src"), { recursive: true });
          writeFileSync(
            join(outside, "Cargo.toml"),
            '[package]\nname = "dep"\nversion = "0.1.0"\nedition = "2021"\n',
          );
          writeFileSync(join(outside, "src", "lib.rs"), "pub fn d() {}\n");
        },
      },
    );
    assert.deepEqual(steps, [
      ["index", "used", 1],
      ["unchanged", "used", 1],
      ["unchanged", "used", 1],
      ["unchanged", "used", 1],
      ["updated", "stale", 1],
    ]);
  });
});

test(
  "real rust-analyzer, sixth review G: the route-off data of every link is recoverable from the route-on store byte for byte",
  needsAnalyzer,
  async () => {
    await scratch(async (root) => {
      const project = join(root, "cfgs");
      writeProject(project, CFG_CRATE);
      const on = await index(project, root, { environment: process.env });
      if (on.state.state === "unavailable" && /rust-src/.test(on.state.reason))
        return;
      assert.equal(on.state.state, "used", JSON.stringify(on.state));
      const off = await index(project, root, {
        environment: process.env,
        toolchains: null,
      });
      const offData = new Map(off.links.map((l) => [l.id, l.data]));
      // D17 clarified: every link's route-off data can be read back from
      // the route-on store byte for byte: an upgrade's record holds it whole;
      // otherwise it is the data without the route's own fields.
      const recovered = (data) =>
        data?.toolchain?.routeOff ??
        Object.fromEntries(
          Object.entries(data ?? {}).filter(
            ([key]) => key !== "toolchain" && key !== "toolchainOutcome",
          ),
        );
      assert.ok(on.links.some((l) => l.data?.toolchain?.routeOff));
      const differs = [];
      for (const l of on.links)
        if (
          JSON.stringify(recovered(l.data)) !==
          JSON.stringify(offData.get(l.id) ?? {})
        )
          differs.push(`${l.targetName}: ${JSON.stringify(l.data)}`);
      assert.deepEqual(differs, []);
    });
  },
);

// The oracle (D17 clarified): crates from the review rounds' selection
// shapes. Every answer the route decides must be what that configuration
// resolves, under default features and without them, and a change of the
// configuration (here the crate's default features, part of the key) must
// re-answer, never reuse.
// Seeds 62072 and 62074–62076 are the seventh review's label misses.
// The last case holds every shape of the manager’s review of 90c66e77
// (items 1, 2 and 5), each labelled seen by one rule only.
for (const [seed, named] of [
  [4301],
  [4302],
  [62072],
  [62074],
  [62075],
  [62076],
  [9001, REVIEW_SHAPES],
])
  test(
    `real rust-analyzer, oracle (seed ${seed}${named ? ", the review shapes" : ""}): every decided answer is right for its own configuration, an answer the settings change is labelled seen, and a changed configuration re-answers`,
    needsAnalyzer,
    async () => {
      await scratch(async (root) => {
        const project = join(root, "oracle");
        const { files, ingredients, expectations, noneSeen } = generateOracle(
          seed,
          5,
          named,
        );
        writeProject(project, files);
        const run = async (store, noDefault) => {
          if (noDefault) setRunControls({ noDefaultFeatures: true });
          try {
            return await index(project, root, {
              environment: process.env,
              store,
              toolchainDirectory: `tc-${store}`,
            });
          } finally {
            if (noDefault) setRunControls({});
          }
        };
        const fast = await run("a.sqlite", false);
        if (
          fast.state.state === "unavailable" &&
          /rust-src/.test(fast.state.reason)
        )
          return;
        const slow = await run("b.sqlite", true);
        assert.equal(fast.state.state, "used", JSON.stringify(fast.state));
        assert.equal(slow.state.state, "used", JSON.stringify(slow.state));
        const wrong = (dump, setting) => {
          const out = [];
          for (const [name, onFast, onSlow] of expectations)
            for (const l of dump.links.filter((l) => l.targetName === name)) {
              if (!l.data?.toolchain || !l.targetSymbol) continue;
              const at = `${l.targetSymbol.file}#${l.targetSymbol.identity}`;
              const want = setting === "fast" ? onFast : onSlow;
              if (!at.includes(want))
                out.push(`${setting} ${name}: ${at}, want ${want}`);
            }
          return out;
        };
        assert.deepEqual(
          [...wrong(fast, "fast"), ...wrong(slow, "slow")],
          [],
          ingredients.join(", "),
        );
        // The control is decided under both settings (not vacuous). In the
        // review-shape crate, whose lib.rs has no cfg-gated import that may
        // bring a trait, a field read with no cfg on the way is labelled
        // none-seen (item 6).
        for (const dump of [fast, slow]) {
          assert.equal(
            dump.links.find((l) => l.targetName === "crate::p0_free")?.data
              ?.toolchain?.origin,
            "toolchain",
          );
          if (!named) continue;
          const read = dump.links.find(
            (l) => l.targetName === "c.inner.go0" && l.data?.toolchain,
          );
          assert.equal(
            read?.data.toolchain.selection,
            "none-seen",
            JSON.stringify(read?.data.toolchain),
          );
          // Not vacuous: every review shape's site is decided, so the label
          // checks above ran on each of them.
          const undecided = expectations
            .map(([name]) => name)
            .filter(
              (name) =>
                !dump.links.some(
                  (l) => l.targetName === name && l.data?.toolchain,
                ),
            );
          assert.deepEqual(undecided, [], "undecided review shapes");
          // Sol review of 3d7fe37e, item 7: an unrelated selected import of
          // the same name, and a module file's own definition, label nothing.
          const wronglySeen = noneSeen.filter((name) =>
            dump.links.some(
              (l) =>
                l.targetName === name &&
                l.data?.toolchain &&
                l.data.toolchain.selection !== "none-seen",
            ),
          );
          assert.deepEqual(wronglySeen, [], "labelled seen with no selection");
        }
        // A changed configuration re-answers: the same store, the crate's
        // default features now empty (fast off), must answer as `slow` did.
        writeFileSync(
          join(project, "Cargo.toml"),
          files["Cargo.toml"].replace('default = ["fast"]', "default = []"),
        );
        const switched = await run("a.sqlite", false);
        assert.equal(
          switched.state.state,
          "used",
          JSON.stringify(switched.state),
        );
        assert.deepEqual(wrong(switched, "slow"), [], "after the switch");
        // The label: a site both settings decide differently is labelled
        // `seen` under both.
        const at = (l) => `${l.targetSymbol?.file}#${l.targetSymbol?.identity}`;
        const slowById = new Map(slow.links.map((l) => [l.id, l]));
        const unlabelled = [];
        for (const l of fast.links) {
          const other = slowById.get(l.id);
          if (!l.data?.toolchain || !other?.data?.toolchain) continue;
          if (at(l) === at(other)) continue;
          for (const [setting, x] of [
            ["fast", l],
            ["slow", other],
          ])
            if (x.data.toolchain.selection !== "seen")
              unlabelled.push(`${setting} ${x.file} ${x.targetName}`);
        }
        assert.deepEqual(unlabelled, [], ingredients.join(", "));
      });
    },
  );

test(
  "real rust-analyzer, seventh review 8: a relative path dependency outside the checkout resolves from the run's copy; restoring it makes the route used",
  needsAnalyzer,
  async () => {
    await scratch(async (root) => {
      const project = join(root, "app");
      writeProject(project, {
        "Cargo.toml":
          '[package]\nname = "app"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\ndep = { path = "../dep" }\n',
        "src/lib.rs": "pub fn a() -> u32 {\n    dep::d()\n}\n",
      });
      const missing = await index(project, root, {
        environment: process.env,
        store: "g.sqlite",
      });
      if (
        missing.state.state === "unavailable" &&
        /rust-src/.test(missing.state.reason)
      )
        return;
      assert.notEqual(
        missing.state.state,
        "used",
        JSON.stringify(missing.state),
      );
      writeProject(join(root, "dep"), {
        "Cargo.toml":
          '[package]\nname = "dep"\nversion = "0.1.0"\nedition = "2021"\n',
        "src/lib.rs": "pub fn d() -> u32 {\n    1\n}\n",
      });
      const restored = await index(project, root, {
        environment: process.env,
        store: "g.sqlite",
      });
      assert.equal(
        restored.state.state,
        "used",
        JSON.stringify(restored.state),
      );
    });
  },
);

// Manager's review of 90c66e77, item 7: an edit to the sources of a path
// dependency outside the checkout re-runs the route; the earlier answer is
// never served.
for (const [name, before, after, site, app] of [
  [
    "an inherent method added beside a blanket impl",
    "pub struct Item;\n",
    "pub struct Item;\nimpl Item {\n    pub fn describe(&self) -> u32 {\n        1\n    }\n}\n",
    "item.describe",
    "pub trait Describe {\n    fn describe(&self) -> u32;\n}\nimpl<T> Describe for T {\n    fn describe(&self) -> u32 {\n        0\n    }\n}\npub fn show(item: &common::Item) -> u32 {\n    item.describe()\n}\n",
  ],
  [
    "a generic function whose return type changes",
    "pub struct A<T>(pub T);\npub struct B<T>(pub T);\npub fn wrap<T>(t: T) -> A<T> {\n    A(t)\n}\n",
    "pub struct A<T>(pub T);\npub struct B<T>(pub T);\npub fn wrap<T>(t: T) -> B<T> {\n    B(t)\n}\n",
    "common::wrap(1u8).go",
    "pub trait Go {\n    fn go(&self) -> u32;\n}\nimpl<T> Go for common::A<T> {\n    fn go(&self) -> u32 {\n        1\n    }\n}\nimpl<T> Go for common::B<T> {\n    fn go(&self) -> u32 {\n        2\n    }\n}\npub fn show() -> u32 {\n    common::wrap(1u8).go()\n}\n",
  ],
])
  test(
    `real rust-analyzer, review of 90c66e77 item 7: ${name} in a path dependency outside the checkout re-runs the route and re-answers`,
    needsAnalyzer,
    async () => {
      await scratch(async (root) => {
        const project = join(root, "app");
        writeProject(project, {
          "Cargo.toml":
            '[package]\nname = "app"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\ncommon = { path = "../common" }\n',
          "src/lib.rs": app,
        });
        const common = {
          "Cargo.toml":
            '[package]\nname = "common"\nversion = "0.1.0"\nedition = "2021"\n',
        };
        writeProject(join(root, "common"), {
          ...common,
          "src/lib.rs": before,
        });
        const first = await index(project, root, {
          environment: process.env,
          store: "g.sqlite",
        });
        if (
          first.state.state === "unavailable" &&
          /rust-src/.test(first.state.reason)
        )
          return;
        assert.equal(first.state.state, "used", JSON.stringify(first.state));
        const target = (dump) => {
          const l = dump.links.find(
            (x) => x.file === "src/lib.rs" && x.targetName === site,
          );
          return l?.data?.toolchain
            ? `${l.resolution} ${l.targetSymbol?.identity ?? ""}`
            : `${l?.resolution} (no answer)`;
        };
        const was = target(first);
        assert.match(was, /^resolved /, was);
        writeProject(join(root, "common"), {
          ...common,
          "src/lib.rs": after,
        });
        const second = await index(project, root, {
          environment: process.env,
          store: "g.sqlite",
        });
        assert.equal(second.state.state, "used", JSON.stringify(second.state));
        assert.notEqual(second.state.cached, true, "the route ran again");
        assert.notEqual(target(second), was, "the answer is not the old one");
      });
    },
  );

// ---------------------------------------------------------------- Sol review of 3d7fe37e

test("Sol review item 2: a site inside an item under an attribute macro the route cannot see through is withheld", async () => {
  const { dump, decided } = await gateCase([GO], { wrapped: GO });
  const site = dump.links.find(
    (l) =>
      l.file === "src/w.rs" && l.kind === "calls" && l.targetName === "t.go",
  );
  assert.ok(site, "the call inside #[external_attr] is a link");
  assert.equal(site.data.toolchain, undefined, JSON.stringify(site.data));
  assert.equal(site.data.toolchainOutcome, "withheld:opaque-expansion");
  assert.equal(decided["withheld:opaque-expansion"], 1);
});

test("only direct builtin tests with exact definitions lift their own reference guard", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    const body = [
      "let things: Vec<a::Thing> = Vec::new(); things.iter().for_each(|t| t.go());",
      "let _: a::Alias = a::VALUE;",
      "let a::Shape(_) = a::Shape(1);",
      "test_marker!();",
    ].join(" ");
    const references = [
      {
        kind: "calls",
        written: "t.go",
        name: "go",
        context: "t.go()",
        target: GO,
      },
      {
        kind: "types",
        written: "a::Alias",
        name: "Alias",
        target: sym("a/Alias#"),
      },
      {
        kind: "values",
        written: "a::VALUE",
        name: "VALUE",
        target: sym("a/VALUE."),
      },
      {
        kind: "patterns",
        written: "a::Shape",
        name: "Shape",
        context: "a::Shape(_)",
        target: sym("a/Shape#"),
      },
      {
        kind: "macros",
        written: "test_marker",
        name: "test_marker",
        context: "test_marker!()",
        target: sym("test_marker!"),
      },
    ];
    const testAttr =
      "rust-analyzer cargo core https://github.com/rust-lang/rust/library/core macros/builtin/test:";
    const fixtures = [
      { name: "direct", prefix: "#[test]", method: body },
      {
        name: "inactive",
        prefix: "#[cfg(any())]\n#[test]",
        method: body,
        noDefinition: true,
      },
      {
        name: "no_definition",
        prefix: "#[test]",
        method: body,
        noDefinition: true,
      },
      { name: "rewritten", prefix: "#[replace]\n#[test]", method: body },
      {
        name: "shadowed",
        prefix: "#[test]",
        method: body,
        nameOfAttr: sym("test:"),
      },
      {
        name: "nested_cfg",
        prefix: "#[test]",
        method: body.replace("things.iter()", "#[cfg(any())] things.iter()"),
      },
      {
        name: "inside_macro",
        prefix: "#[test]",
        method: body.replace("t.go()", "identity!(t.go())"),
      },
      {
        name: "enclosed",
        prefix: "#[replace]\nmod wrapped {\n#[test]",
        method: body,
        suffix: "\n}",
      },
    ];
    const text = [
      "pub mod a;",
      "use a::test;",
      "macro_rules! test_marker { () => { () }; }",
      ...fixtures.map(
        ({ name, prefix, method, suffix }) =>
          `${prefix}\nfn ${name}() { ${method} }${suffix ?? ""}`,
      ),
    ].join("\n");
    const declarations =
      GATES["src/a.rs"] +
      "\npub mod test {}\npub type Alias = u8;\npub const VALUE: u8 = 1;\npub struct Shape(pub u8);\n";
    writeProject(project, {
      ...GATES,
      "src/lib.rs": text,
      "src/a.rs": declarations,
    });
    const scip = join(root, "answer.scip");
    const lib = fixtures.flatMap(({ name, noDefinition, nameOfAttr }, i) => [
      [...at(text, "#[test]", "test", i), nameOfAttr ?? testAttr, false],
      ...(noDefinition
        ? []
        : [[...at(text, `fn ${name}()`, name), sym(`${name}().`), true]]),
      ...references.map(({ written, name, context, target }) => [
        ...at(text, context ?? written, name, i),
        target,
        false,
      ]),
    ]);
    writeFileSync(
      scip,
      encodeScip({
        "src/lib.rs": [
          ...lib,
          [
            ...at(text, "macro_rules! test_marker", "test_marker"),
            sym("test_marker!"),
            true,
          ],
        ],
        "src/a.rs": references
          .filter(({ kind }) => kind !== "macros")
          .map(({ name, target }) => [
            ...at(
              declarations,
              {
                go: "pub fn go",
                Alias: "pub type Alias",
                VALUE: "pub const VALUE",
                Shape: "pub struct Shape",
              }[name],
              name,
            ),
            target,
            true,
          ]),
      }),
    );
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      metadata: metadata(),
    });
    const dump = await index(project, root, {
      environment: environment(tools),
    });
    assert.equal(dump.state.state, "used");
    for (const { kind, written, name } of references) {
      const links = dump.links
        .filter(
          (l) =>
            l.file === "src/lib.rs" &&
            l.kind === kind &&
            l.targetName === written,
        )
        .sort((a, b) => a.range.start - b.range.start);
      assert.equal(links.length, fixtures.length, written);
      for (const [i, site] of links.entries()) {
        const owner = fixtures[i].name;
        if (
          owner === "direct" ||
          (owner === "inside_macro" && kind !== "calls")
        ) {
          assert.equal(site.targetSymbol?.name, name, JSON.stringify(site));
          assert.ok(site.data.toolchain, JSON.stringify(site));
          continue;
        }
        const expected =
          owner === "inactive" || (owner === "nested_cfg" && kind === "calls")
            ? "withheld:impossible-cfg"
            : "withheld:opaque-expansion";
        assert.equal(
          site.data.toolchain,
          undefined,
          JSON.stringify({ owner, site }),
        );
        assert.equal(
          site.data.toolchainOutcome,
          expected,
          JSON.stringify({ owner, site }),
        );
      }
    }
  });
});

test("Sol review item 4: a manifest edited while the route runs never reaches it; the run reads what the index captured", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, GATES);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    const fifo = join(root, "resume");
    execFileSync("mkfifo", ["-m", "600", fifo]);
    const paused = join(root, "paused");
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      metadata: metadata(),
      pauseFifo: fifo,
      pauseOnce: join(root, "once"),
      pauseReady: paused,
    });
    const running = index(project, root, { environment: environment(tools) });
    // The fake rustc holds the run after the capture, before the copy.
    await ready(paused, running);
    writeFileSync(
      join(project, "Cargo.toml"),
      GATES["Cargo.toml"] + "\n[features]\ndefault = []\n",
    );
    writeFileSync(fifo, "resume\n");
    const dump = await running;
    assert.equal(dump.state.state, "used", JSON.stringify(dump.state));
    const seen = JSON.parse(readFileSync(tools.seen, "utf8"));
    assert.equal(seen.manifest, GATES["Cargo.toml"]);
  });
});

test("Sol review item 6: the key changes with rustc's commit when its release is held constant", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, GATES);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      metadata: metadata(),
      rustcCommit: "aaaa",
    });
    const first = await index(project, root, {
      environment: environment(tools),
    });
    assert.equal(first.state.state, "used");
    const again = await index(project, root, {
      environment: environment(tools),
    });
    assert.equal(note(again.report, "available").cached, true);
    const file = join(root, "tools", "behaviour.json");
    writeFileSync(
      file,
      JSON.stringify({
        ...JSON.parse(readFileSync(file, "utf8")),
        rustcCommit: "bbbb",
      }),
    );
    const changed = await index(project, root, {
      environment: environment(tools),
    });
    assert.equal(note(changed.report, "available").cached, false);
    assert.equal(runs(tools), 2);
  });
});

const solPackage = (name, extras = "") =>
  `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n${extras}`;
const solShapes = (n) =>
  `pub struct A<T>(pub T);\npub struct B<T>(pub T);\npub fn wrap<T>(t: T) -> ${n}<T> {\n    ${n}(t)\n}\n`;
const solApp =
  "pub trait Go {\n    fn go(&self) -> u32;\n}\nimpl<T> Go for common::A<T> {\n    fn go(&self) -> u32 {\n        1\n    }\n}\nimpl<T> Go for common::B<T> {\n    fn go(&self) -> u32 {\n        2\n    }\n}\npub fn show() -> u32 {\n    common::wrap(1u8).go()\n}\n";
/** The product path (trusted, a sync per query) on a project; the stored target of a site. */
async function productRoute(project, home) {
  await initializeWorkspace(project, undefined, { trust: "trusted" });
  writeFileSync(
    join(project, ".pymtheg/settings.json"),
    '{"version":1,"scenarios":{},"graph":{"toolchain":{"go":false}}}',
  );
  const saved = process.env.CARGO_HOME;
  const spawning = channel("child_process");
  let launches = 0;
  const onSpawn = () => {
    launches++;
  };
  const run = async (command) => {
    launches = 0;
    if (home) process.env.CARGO_HOME = home;
    spawning.subscribe(onSpawn);
    try {
      return await executeGraph({
        command,
        root: project,
        ...(command === "file" ? { args: ["src/lib.rs"] } : {}),
      });
    } finally {
      spawning.unsubscribe(onSpawn);
      if (home) {
        if (saved === undefined) delete process.env.CARGO_HOME;
        else process.env.CARGO_HOME = saved;
      }
    }
  };
  const target = (name) => {
    const store = new SqliteGraphStore(storagePath(project, "graph"));
    try {
      const symbols = new Map(store.findSymbols().map((x) => [x.id, x]));
      const l = store.links().find((x) => x.targetName === name);
      return l ? (symbols.get(l.targetId)?.identity ?? null) : undefined;
    } finally {
      store.close();
    }
  };
  const assertSourceOnly = async (response) => {
    assert.equal(response.sync.complete, true);
    assert.equal(response.toolchain.rust.state, "stale");
    assert.deepEqual(response.staleFiles, []);
    assert.equal(launches, 0, "source-first sync starts no child process");
    const current = new SqliteGraphStore(
      storagePath(project, "graph"),
      undefined,
      { readOnly: true },
    );
    const source = new SqliteGraphStore(
      join(dirname(project), "source-only.sqlite"),
      current.projectId,
    );
    try {
      await indexProject(project, new LanguageRegistry([rust]), source, {
        excludeDirectories: [".pymtheg"],
      });
      assert.deepEqual(current.moduleLinks("rust"), source.moduleLinks("rust"));
    } finally {
      source.close();
      current.close();
    }
  };
  return { run, target, assertSourceOnly, launches: () => launches };
}

for (const [name, setup] of [
  [
    "a [patch.crates-io] in the user's Cargo configuration",
    (root, project, home) => {
      const dep = join(root, "patch-source");
      writeProject(project, {
        "Cargo.toml": solPackage("app", '[dependencies]\ncommon = "0.1"\n'),
        "src/lib.rs": solApp,
      });
      writeProject(home, {
        "config.toml": `[patch.crates-io]\ncommon = { path = ${JSON.stringify(dep)} }\n`,
      });
      writeProject(dep, {
        "Cargo.toml": solPackage("common"),
        "src/lib.rs": solShapes("A"),
      });
      return join(dep, "src/lib.rs");
    },
  ],
  [
    "a paths override in the user's Cargo configuration",
    (root, project, home) => {
      const base = join(root, "base");
      const override = join(root, "override");
      writeProject(project, {
        "Cargo.toml": solPackage("app", '[dependencies]\ncommon = "0.1"\n'),
        "src/lib.rs": solApp,
      });
      writeProject(home, {
        "config.toml": `paths = [${JSON.stringify(override)}]\n[patch.crates-io]\ncommon = { path = ${JSON.stringify(base)} }\n`,
      });
      writeProject(base, {
        "Cargo.toml": solPackage("common"),
        "src/lib.rs": solShapes("B"),
      });
      writeProject(override, {
        "Cargo.toml": solPackage("common"),
        "src/lib.rs": solShapes("A"),
      });
      return join(override, "src/lib.rs");
    },
  ],
  [
    "an external vendor tree",
    (root, project) => {
      const vendor = join(root, "vendor");
      writeProject(project, {
        "Cargo.toml": solPackage("app", '[dependencies]\ncommon = "0.1"\n'),
        ".cargo/config.toml": `[source.crates-io]\nreplace-with = "vendored-sources"\n[source.vendored-sources]\ndirectory = ${JSON.stringify(vendor)}\n`,
        "src/lib.rs": solApp,
      });
      writeProject(join(vendor, "common"), {
        "Cargo.toml": solPackage("common"),
        ".cargo-checksum.json": '{"files":{},"package":null}\n',
        "src/lib.rs": solShapes("A"),
      });
      return join(vendor, "common/src/lib.rs");
    },
  ],
]) {
  test(
    `real rust-analyzer, Sol review item 3: an edit to the source ${name} selects syncs source-first and then re-answers`,
    needsAnalyzer,
    async () => {
      await scratch(async (root) => {
        const project = join(root, "app");
        const home = join(root, "cargo-home");
        mkdirSync(home, { recursive: true });
        const edited = setup(root, project, home);
        const route = await productRoute(project, home);
        const first = await route.run("index");
        if (
          first.toolchain?.rust?.state === "unavailable" &&
          /rust-src/.test(first.toolchain.rust.reason)
        )
          return;
        assert.equal(
          first.toolchain.rust.state,
          "used",
          JSON.stringify(first.toolchain.rust),
        );
        assert.match(
          route.target("common::wrap(1u8).go") ?? "",
          /Go for common::A/,
        );
        assert.ok(
          route.launches() > 0,
          "the cold index launches the toolchain",
        );
        writeFileSync(edited, solShapes("B"));
        const second = await route.run("file");
        assert.equal(
          second.sync.mode,
          "updated",
          "the key follows the resolved source",
        );
        await route.assertSourceOnly(second);
        assert.equal(route.target("common::wrap(1u8).go"), null);
        const refreshed = await route.run("index");
        assert.equal(refreshed.toolchain.rust.state, "used");
        assert.match(
          route.target("common::wrap(1u8).go") ?? "",
          /Go for common::B/,
        );
      });
    },
  );
}

test(
  "real rust-analyzer, Sol review item 3: an edit to a build script's declared rerun-if-changed input syncs source-first and then re-answers",
  needsAnalyzer,
  async () => {
    await scratch(async (root) => {
      const project = join(root, "app");
      const input = join(root, "input.txt");
      writeFileSync(input, "A");
      writeProject(project, {
        "Cargo.toml": solPackage("app"),
        "build.rs": `fn main() {\n    let pick = std::fs::read_to_string(${JSON.stringify(input)}).unwrap();\n    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("chosen.rs");\n    std::fs::write(out, format!("fn make() -> {pick} {{ {pick} }}")).unwrap();\n    println!("cargo:rerun-if-changed={}", ${JSON.stringify(input)});\n}\n`,
        "src/lib.rs":
          'pub struct A;\nimpl A {\n    pub fn go(&self) -> u32 {\n        1\n    }\n}\npub struct B;\nimpl B {\n    pub fn go(&self) -> u32 {\n        2\n    }\n}\ninclude!(concat!(env!("OUT_DIR"), "/chosen.rs"));\npub fn show() -> u32 {\n    make().go()\n}\n',
      });
      const route = await productRoute(project);
      const first = await route.run("index");
      if (
        first.toolchain?.rust?.state === "unavailable" &&
        /rust-src/.test(first.toolchain.rust.reason)
      )
        return;
      assert.equal(
        first.toolchain.rust.state,
        "used",
        JSON.stringify(first.toolchain.rust),
      );
      assert.equal(route.target("make().go"), "impl A::go");
      assert.ok(route.launches() > 0, "the cold index launches the toolchain");
      writeFileSync(input, "B");
      const second = await route.run("file");
      assert.equal(
        second.sync.mode,
        "updated",
        "the key follows the declared input",
      );
      await route.assertSourceOnly(second);
      assert.equal(route.target("make().go"), null);
      const refreshed = await route.run("index");
      assert.equal(refreshed.toolchain.rust.state, "used");
      assert.equal(route.target("make().go"), "impl B::go");
    });
  },
);

test(
  "real rust-analyzer, Sol review item 1: two packages of one name and version (a checkout one and a vendored one) give no answer",
  needsAnalyzer,
  async () => {
    await scratch(async (root) => {
      const project = join(root, "app");
      const vendor = join(root, "vendor");
      const thing = (n) =>
        `pub struct Thing;\nimpl Thing {\n    pub fn go(&self) -> u32 {\n        ${n}\n    }\n}\npub fn make() -> Thing {\n    Thing\n}\n`;
      writeProject(project, {
        "Cargo.toml": solPackage(
          "app",
          '[workspace]\nmembers = ["local"]\n[dependencies]\nlocal = { package = "common", path = "local" }\nremote = { package = "common", version = "0.1" }\n',
        ),
        ".cargo/config.toml": `[source.crates-io]\nreplace-with = "vendored-sources"\n[source.vendored-sources]\ndirectory = ${JSON.stringify(vendor)}\n`,
        "src/lib.rs":
          "pub fn show() -> u32 {\n    remote::make().go()\n}\npub fn control() -> u32 {\n    local::make().go()\n}\n",
        "local/Cargo.toml": solPackage("common"),
        "local/src/lib.rs": thing(1),
      });
      writeProject(join(vendor, "common"), {
        "Cargo.toml": solPackage("common"),
        ".cargo-checksum.json": '{"files":{},"package":null}\n',
        "src/lib.rs": thing(2),
      });
      const dump = await index(project, root, { environment: process.env });
      if (
        dump.state.state === "unavailable" &&
        /rust-src/.test(dump.state.reason)
      )
        return;
      assert.equal(dump.state.state, "used", JSON.stringify(dump.state));
      const show = dump.links.find(
        (l) => l.file === "src/lib.rs" && l.targetName === "remote::make().go",
      );
      assert.ok(show, "the remote call is a link");
      assert.equal(show.data?.toolchain, undefined, JSON.stringify(show.data));
      assert.notEqual(show.targetSymbol?.file, "local/src/lib.rs");
      assert.ok(
        note(dump.report, "available").join["none:ambiguous-package"] >= 1,
      );
    });
  },
);

test(
  "real rust-analyzer, Sol review item 5: a transitive relative path dependency outside the checkout (app -> ../dep -> ../child) resolves from the run's copy",
  needsAnalyzer,
  async () => {
    await scratch(async (root) => {
      const project = join(root, "app");
      writeProject(project, {
        "Cargo.toml": solPackage(
          "app",
          '[dependencies]\ncommon = { path = "../dep" }\n',
        ),
        "src/lib.rs": solApp,
      });
      writeProject(join(root, "dep"), {
        "Cargo.toml": solPackage(
          "common",
          '[dependencies]\ninner = { path = "../child" }\n',
        ),
        "src/lib.rs": "pub use inner::{wrap, A, B};\n",
      });
      writeProject(join(root, "child"), {
        "Cargo.toml": solPackage("inner"),
        "src/lib.rs": solShapes("A"),
      });
      const dump = await index(project, root, { environment: process.env });
      if (
        dump.state.state === "unavailable" &&
        /rust-src/.test(dump.state.reason)
      )
        return;
      assert.equal(dump.state.state, "used", JSON.stringify(dump.state));
      const call = dump.links.find(
        (l) => l.targetName === "common::wrap(1u8).go",
      );
      assert.ok(call?.data?.toolchain, JSON.stringify(call?.data));
    });
  },
);

test(
  "real rust-analyzer, Sol review item 6: the recorded cfg flags are Cargo's (the nearer scalar rustflags only), and a [build] table with a trailing comment is read",
  needsAnalyzer,
  async () => {
    await scratch(async (root) => {
      const project = join(root, "app");
      const home = join(root, "cargo-home");
      writeProject(home, {
        "config.toml": '[build]\nrustflags = "--cfg config_far"\n',
      });
      writeProject(project, {
        "Cargo.toml": solPackage("app"),
        ".cargo/config.toml":
          '[build] # build settings\nrustflags = "--cfg config_near"\ntarget = ["x86_64-unknown-linux-gnu"]\n',
        "src/lib.rs":
          "#![allow(unexpected_cfgs)]\npub struct A;\nimpl A {\n    pub fn go(&self) -> u32 {\n        1\n    }\n}\npub struct B;\nimpl B {\n    pub fn go(&self) -> u32 {\n        2\n    }\n}\n#[cfg(all(config_near, config_far))]\nfn make() -> A {\n    A\n}\n#[cfg(not(all(config_near, config_far)))]\nfn make() -> B {\n    B\n}\npub fn show() -> u32 {\n    make().go()\n}\n",
      });
      const dump = await index(project, root, {
        environment: { ...process.env, CARGO_HOME: home },
      });
      if (
        dump.state.state === "unavailable" &&
        /rust-src/.test(dump.state.reason)
      )
        return;
      if (process.arch !== "x64" || process.platform !== "linux") return;
      assert.equal(dump.state.state, "used", JSON.stringify(dump.state));
      assert.match(dump.state.configuration, /rustflags --cfg config_near$/);
      assert.doesNotMatch(dump.state.configuration, /config_far/);
      const call = dump.links.find((l) => l.targetName === "make().go");
      assert.equal(
        call?.targetSymbol?.identity,
        "impl B::go",
        JSON.stringify(call?.data),
      );
    });
  },
);

test(
  "real rust-analyzer, Opus review of 3d7fe37e: a relative [patch] path in the checkout's Cargo configuration resolves from the run's copy",
  needsAnalyzer,
  async () => {
    await scratch(async (root) => {
      const project = join(root, "app");
      writeProject(project, {
        "Cargo.toml": solPackage("app", '[dependencies]\ncommon = "0.1"\n'),
        ".cargo/config.toml":
          '[patch.crates-io]\ncommon = { path = "../patched" }\n',
        "src/lib.rs": solApp,
      });
      writeProject(join(root, "patched"), {
        "Cargo.toml": solPackage("common"),
        "src/lib.rs": solShapes("A"),
      });
      const dump = await index(project, root, { environment: process.env });
      if (
        dump.state.state === "unavailable" &&
        /rust-src/.test(dump.state.reason)
      )
        return;
      assert.equal(dump.state.state, "used", JSON.stringify(dump.state));
      const call = dump.links.find(
        (l) => l.targetName === "common::wrap(1u8).go",
      );
      assert.ok(call?.data?.toolchain, JSON.stringify(call?.data));
    });
  },
);

// ---------------------------------------------------------------- C-109: declared compiler inputs

const { rustInputs: readRustInputs, localRustInputs } = await import(
  "../dist/shared/config.js"
);
const { writeRustInputs, readLocalTrust, revokeTrust } = await import(
  "../dist/project/local-trust.js"
);
const MAIN_JS = fileURLToPath(new URL("../dist/cli/main.js", import.meta.url));

/** Git with no user or system configuration and fixed dates. */
const gitIn = (cwd, ...args) =>
  execFileSync(
    "git",
    [
      "-c",
      "user.name=fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "core.hooksPath=/dev/null",
      ...args,
    ],
    {
      cwd,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
        GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
      },
    },
  ).trim();
const NESTED = "1".repeat(40);
/**
 * A child repository (a symbolic link, an executable file and a nested Git
 * link), its export and raw commit object, and a parent checkout (the gate
 * project) that records it at `vendor/child` and leaves it unpopulated.
 */
function gitlinkFixture(root, childFiles = {}, childLinks = {}) {
  const child = join(root, "child-src");
  writeProject(child, {
    "Cargo.toml": '[package]\nname = "child"\nversion = "0.1.0"\n',
    "src/lib.rs": "pub fn child() {}\n",
    "run.sh": "#!/bin/sh\nexit 0\n",
    ".gitmodules":
      '[submodule "inner"]\n\tpath = deps/inner\n\turl = https://example.invalid/inner.git\n',
    ...childFiles,
  });
  chmodSync(join(child, "run.sh"), 0o755);
  execFileSync("ln", ["-s", "src/lib.rs", join(child, "lib-link.rs")]);
  for (const [path, target] of Object.entries(childLinks))
    execFileSync("ln", ["-s", target, join(child, path)]);
  gitIn(child, "init", "-q", "--template=");
  gitIn(child, "add", "-A");
  gitIn(
    child,
    "update-index",
    "--add",
    "--cacheinfo",
    `160000,${NESTED},deps/inner`,
  );
  gitIn(child, "commit", "-q", "-m", "child");
  const commit = gitIn(child, "rev-parse", "HEAD");
  const tree = gitIn(child, "rev-parse", "HEAD^{tree}");
  const files = join(root, "inputs", "child");
  mkdirSync(files, { recursive: true });
  execFileSync("sh", [
    "-c",
    `git -C "$1" archive HEAD | tar -x -C "$2"`,
    "sh",
    child,
    files,
  ]);
  mkdirSync(join(files, "deps", "inner"), { recursive: true });
  const commitObject = join(root, "inputs", "child.commit");
  writeFileSync(
    commitObject,
    execFileSync("git", ["-C", child, "cat-file", "commit", "HEAD"]),
  );
  const project = join(root, "project");
  writeProject(project, GATES);
  gitIn(project, "init", "-q", "--template=");
  gitIn(project, "add", "-A");
  gitIn(
    project,
    "update-index",
    "--add",
    "--cacheinfo",
    `160000,${commit},vendor/child`,
  );
  gitIn(project, "commit", "-q", "-m", "parent");
  const declaration = {
    version: 1,
    gitlinks: [
      {
        path: "vendor/child",
        files,
        commitObject,
        nested: [{ path: "deps/inner", commit: NESTED }],
      },
    ],
  };
  return { child, commit, tree, files, commitObject, project, declaration };
}
const ids = (dump) => dump.links.map((l) => l.id).sort();

test("C-109: verified Git-link contents reach only the compiler copy, under their own key; warm reuses it and no declaration keys as before", async () => {
  await scratch(async (root) => {
    const fx = gitlinkFixture(root);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      metadata: metadata(),
    });
    const env = { environment: environment(tools) };
    const before = treeHash(fx.project);
    const plain = await index(fx.project, root, env);
    assert.equal(plain.state.state, "used");
    assert.equal(plain.state.inputs, undefined);
    let seen = JSON.parse(readFileSync(tools.seen, "utf8"));
    assert.equal(seen.files.includes("vendor/child/src/lib.rs"), false);
    const cold = await index(fx.project, root, {
      ...env,
      rustInputs: fx.declaration,
    });
    assert.equal(cold.state.state, "used", JSON.stringify(cold.state));
    assert.equal(cold.state.cached, false);
    assert.notEqual(cold.state.key, plain.state.key);
    assert.deepEqual(
      cold.state.inputs.gitlinks.map(({ path, commit, tree, nested }) => [
        path,
        commit,
        tree,
        nested,
      ]),
      [["vendor/child", fx.commit, fx.tree, 1]],
    );
    assert.equal(cold.state.inputs.pkgConfig, "absent");
    seen = JSON.parse(readFileSync(tools.seen, "utf8"));
    for (const file of [
      "vendor/child/src/lib.rs",
      "vendor/child/run.sh",
      "vendor/child/lib-link.rs",
      "vendor/child/deps/inner",
    ])
      assert.ok(seen.files.includes(file), file);
    // The checkout is never written; its Git link stays unpopulated.
    assert.equal(treeHash(fx.project), before);
    assert.equal(existsSync(join(fx.project, "vendor")), false);
    // The capture is the same with and without the declaration.
    assert.deepEqual(ids(cold), ids(plain));
    const warm = await index(fx.project, root, {
      ...env,
      rustInputs: fx.declaration,
    });
    assert.equal(warm.state.cached, true);
    assert.equal(warm.state.key, cold.state.key);
    assert.equal(runs(tools), 2);
    // Without the declaration again: the first key, from the cache.
    const again = await index(fx.project, root, env);
    assert.equal(again.state.key, plain.state.key);
    assert.equal(again.state.cached, true);
    assert.equal(runs(tools), 2);
  });
});

test("C-109: an edited, removed, extra or unreadable byte, a wrong commit, an escaping link or a populated nested Git link is refused; source-only rows stand", async () => {
  await scratch(async (root) => {
    const fx = gitlinkFixture(root);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      metadata: metadata(),
    });
    const off = await index(fx.project, root, { toolchains: null });
    const refused = async (change, pattern, restore) => {
      change();
      try {
        const dump = await index(fx.project, root, {
          environment: environment(tools),
          rustInputs: fx.declaration,
        });
        assert.equal(dump.state.state, "unavailable", String(pattern));
        assert.match(dump.state.reason, pattern);
        assert.match(dump.state.reason, /^declared compiler inputs: /);
        assert.deepEqual(
          dump.links.map((l) => [l.id, l.resolution, l.targetId]),
          off.links.map((l) => [l.id, l.resolution, l.targetId]),
        );
      } finally {
        restore();
      }
    };
    const lib = join(fx.files, "src", "lib.rs");
    const text = readFileSync(lib, "utf8");
    await refused(
      () => writeFileSync(lib, text.replace("child", "chilD")),
      /vendor\/child contents do not match commit/,
      () => writeFileSync(lib, text),
    );
    const manifest = join(fx.files, "Cargo.toml");
    const manifestText = readFileSync(manifest, "utf8");
    await refused(
      () => rmSync(manifest),
      /contents do not match commit/,
      () => writeFileSync(manifest, manifestText),
    );
    const extra = join(fx.files, "extra.rs");
    await refused(
      () => writeFileSync(extra, "x"),
      /contents do not match commit/,
      () => rmSync(extra, { force: true }),
    );
    const empty = join(fx.files, "empty");
    await refused(
      () => mkdirSync(empty),
      /empty is.* an empty folder|empty folder/,
      () => rmSync(empty, { recursive: true, force: true }),
    );
    const run = join(fx.files, "run.sh");
    await refused(
      () => chmodSync(run, 0o644),
      /contents do not match commit/,
      () => chmodSync(run, 0o755),
    );
    if (process.getuid?.() !== 0)
      await refused(
        () => chmodSync(lib, 0o000),
        /src\/lib.rs in a Git link input is unreadable/,
        () => chmodSync(lib, 0o644),
      );
    const out = join(fx.files, "out");
    await refused(
      () => execFileSync("ln", ["-s", "../../../x", out]),
      /out links out of its Git link/,
      () => rmSync(out, { force: true }),
    );
    const inner = join(fx.files, "deps", "inner", "x");
    await refused(
      () => writeFileSync(inner, "x"),
      /nested Git link deps\/inner is not empty/,
      () => rmSync(inner, { force: true }),
    );
    const object = readFileSync(fx.commitObject);
    await refused(
      () =>
        writeFileSync(
          fx.commitObject,
          Buffer.concat([object, Buffer.from("\n")]),
        ),
      /commit object is not the recorded commit/,
      () => writeFileSync(fx.commitObject, object),
    );
    // Still valid after every restore.
    const dump = await index(fx.project, root, {
      environment: environment(tools),
      rustInputs: fx.declaration,
    });
    assert.equal(dump.state.state, "used", JSON.stringify(dump.state));
  });
});

test("C-109: Git-link confinement follows intermediate symlinks before parent steps", async () => {
  await scratch(async (root) => {
    const { verifyRustInputs } = await import(
      "../dist/graph/languages/rust/toolchain-inputs.js"
    );
    const fx = gitlinkFixture(
      root,
      {},
      {
        "src/up": "..",
        outside: "src/up/..",
      },
    );
    const result = await verifyRustInputs(fx.project, fx.declaration, "");
    assert.match(result.unavailable ?? "", /outside links out of its Git link/);
  });
});

test("C-109: confinement: unclean, overlapping, unrecorded, staged, populated and in-checkout declarations are refused", async () => {
  await scratch(async (root) => {
    const fx = gitlinkFixture(root);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      metadata: metadata(),
    });
    const [link] = fx.declaration.gitlinks;
    const reason = async (gitlinks, project = fx.project) => {
      const dump = await index(project, root, {
        environment: environment(tools),
        rustInputs: { version: 1, gitlinks },
      });
      assert.equal(dump.state.state, "unavailable");
      return dump.state.reason;
    };
    assert.match(
      await reason([{ ...link, path: "../x" }]),
      /is not a clean relative path/,
    );
    assert.match(
      await reason([{ ...link, path: "vendor/child/.git" }]),
      /is not a clean relative path/,
    );
    assert.match(
      await reason([link, { ...link, path: "vendor/child/deps" }]),
      /vendor\/child\/deps is inside the declared Git link vendor\/child/,
    );
    assert.match(await reason([link, link]), /declared twice/);
    assert.match(
      await reason([{ ...link, path: "src" }]),
      /src is not a recorded Git link of the checkout/,
    );
    // Contents inside the checkout, and a checkout inside the contents.
    const inside = join(fx.project, "notes", "child");
    cpSync(fx.files, inside, { recursive: true });
    assert.match(
      await reason([{ ...link, files: inside }]),
      /contents overlap the checkout/,
    );
    rmSync(join(fx.project, "notes"), { recursive: true, force: true });
    assert.match(
      await reason([{ ...link, files: root }]),
      /contents overlap the checkout/,
    );
    // Populated in the checkout.
    writeProject(fx.project, { "vendor/child/README": "x" });
    assert.match(await reason([link]), /already populated in the checkout/);
    rmSync(join(fx.project, "vendor"), { recursive: true, force: true });
    // The index records another commit than HEAD.
    gitIn(
      fx.project,
      "update-index",
      "--cacheinfo",
      `160000,${"2".repeat(40)},vendor/child`,
    );
    assert.match(await reason([link]), /has a staged Git link change/);
    // Recorded and committed: the old contents are another commit's.
    gitIn(fx.project, "commit", "-q", "-m", "bump");
    assert.match(await reason([link]), /is not the recorded commit/);
    // The parent records the new commit and its contents are declared.
    const next = gitlinkFixture(join(root, "next"), {
      "src/more.rs": "pub fn more() {}\n",
    });
    gitIn(
      fx.project,
      "update-index",
      "--cacheinfo",
      `160000,${next.commit},vendor/child`,
    );
    gitIn(fx.project, "commit", "-q", "-m", "bump again");
    const dump = await index(fx.project, root, {
      environment: environment(tools),
      rustInputs: next.declaration,
    });
    assert.equal(dump.state.state, "used", JSON.stringify(dump.state));
    assert.equal(dump.state.inputs.gitlinks[0].commit, next.commit);
  });
});

test("C-109: the declared native files and the effective pkg-config are in the key; a change runs the route again, a different pkg-config is refused", async () => {
  await scratch(async (root) => {
    const fx = gitlinkFixture(root);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      metadata: metadata(),
    });
    const fuse = join(root, "fuse");
    writeProject(fuse, {
      "usr/include/fuse.h": "#define FUSE 29\n",
      "usr/lib64/pkgconfig/fuse.pc": "prefix=/x\nVersion: 2.9.9\n",
    });
    const helper = join(root, "helper");
    writeProject(helper, {
      "pkg-config": `#!/bin/sh\nPKG_CONFIG_PATH=${fuse}/usr/lib64/pkgconfig exec /usr/bin/pkg-config "$@"\n`,
    });
    chmodSync(join(helper, "pkg-config"), 0o755);
    const declaration = {
      ...fx.declaration,
      native: { paths: [fuse], pkgConfig: join(helper, "pkg-config") },
    };
    const env = {
      environment: environment(tools, {
        PATH: `${dirname(tools.runs)}${delimiter}${helper}`,
      }),
      rustInputs: declaration,
    };
    const cold = await index(fx.project, root, env);
    assert.equal(cold.state.state, "used", JSON.stringify(cold.state));
    assert.match(cold.state.inputs.native, /^[0-9a-f]{64}$/);
    assert.match(cold.state.inputs.pkgConfig, /^[0-9a-f]{64}$/);
    const warm = await index(fx.project, root, env);
    assert.equal(warm.state.cached, true);
    assert.equal(runs(tools), 1);
    // A native header changes: the warm answer is not reused.
    writeFileSync(join(fuse, "usr/include/fuse.h"), "#define FUSE 30\n");
    const header = await index(fx.project, root, env);
    assert.equal(header.state.cached, false);
    assert.notEqual(header.state.key, cold.state.key);
    assert.equal(runs(tools), 2);
    // The pkg-config helper changes.
    writeFileSync(
      join(helper, "pkg-config"),
      readFileSync(join(helper, "pkg-config"), "utf8") + "# changed\n",
    );
    const wrapper = await index(fx.project, root, env);
    assert.equal(wrapper.state.cached, false);
    assert.equal(runs(tools), 3);
    // Another pkg-config earlier on PATH is not the declared one.
    const other = join(root, "other");
    writeProject(other, { "pkg-config": "#!/bin/sh\n" });
    chmodSync(join(other, "pkg-config"), 0o755);
    const shadowed = await index(fx.project, root, {
      ...env,
      environment: environment(tools, {
        PATH: `${other}${delimiter}${dirname(tools.runs)}${delimiter}${helper}`,
      }),
    });
    assert.equal(shadowed.state.state, "unavailable");
    assert.match(shadowed.state.reason, /is not the declared/);
    chmodSync(join(other, "pkg-config"), 0o644);
    const skipped = await index(fx.project, root, {
      ...env,
      environment: environment(tools, {
        PATH: `${other}${delimiter}${dirname(tools.runs)}${delimiter}${helper}`,
      }),
    });
    assert.equal(skipped.state.state, "used");
    assert.equal(
      skipped.state.inputs.pkgConfig,
      wrapper.state.inputs.pkgConfig,
    );
    // A native path inside the checkout.
    const insideNative = await index(fx.project, root, {
      ...env,
      rustInputs: {
        ...declaration,
        native: { paths: [join(fx.project, "src")] },
      },
    });
    assert.equal(insideNative.state.state, "unavailable");
    assert.match(insideNative.state.reason, /overlaps the checkout/);
  });
});

test("C-109: only this machine's trusted answer holds declared inputs; committed settings and other forms cannot", async () => {
  // The form: unknown settings, versions and relative paths are refused.
  const good = {
    version: 1,
    gitlinks: [{ path: "a", files: "/x", commitObject: "/y" }],
  };
  assert.deepEqual(readRustInputs(good), good);
  assert.throws(() => readRustInputs({ ...good, version: 2 }), /version/);
  assert.throws(() => readRustInputs({ ...good, fetch: true }), /unknown/);
  assert.throws(
    () =>
      readRustInputs({
        version: 1,
        gitlinks: [{ path: "a", files: "x", commitObject: "/y" }],
      }),
    /absolute/,
  );
  assert.throws(
    () => readRustInputs({ version: 1, gitlinks: [] }),
    /declares nothing/,
  );
  assert.throws(() => graphConfig({ rustInputs: good }), /Unknown graph/);
  const config = (graph = {}) => ({
    version: 1,
    scenarios: {},
    graph: graphConfig(graph),
  });
  const trusted = { trust: "trusted", rustInputs: good };
  assert.deepEqual(localRustInputs(config(), trusted), good);
  assert.equal(
    localRustInputs(config(), { ...trusted, trust: "source-only" }),
    undefined,
  );
  assert.equal(
    localRustInputs(config({ trust: "source-only" }), trusted),
    undefined,
  );
  assert.equal(
    localRustInputs(config({ toolchain: { rust: false } }), trusted),
    undefined,
  );
  assert.equal(
    localRustInputs(config(), { ...trusted, toolchain: { rust: false } }),
    undefined,
  );
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, GATES);
    await initializeWorkspace(project, undefined, {});
    await assert.rejects(writeRustInputs(project, good), /not trusted/);
    await revokeTrust(project);
    await initializeWorkspace(project, undefined, { trust: "source-only" });
    await assert.rejects(writeRustInputs(project, good), /not trusted/);
    await revokeTrust(project);
    await initializeWorkspace(project, undefined, { trust: "trusted" });
    // The user entry point: a declaration inside the checkout is refused.
    writeFileSync(join(project, "inputs.json"), JSON.stringify(good));
    const cli = (...args) =>
      spawnSyncNode([MAIN_JS, "trust", ...args], project);
    const inside = cli("--rust-inputs", "inputs.json", ".");
    assert.notEqual(inside.status, 0);
    assert.match(inside.stderr, /outside the checkout/);
    writeFileSync(join(root, "inputs.json"), JSON.stringify(good));
    const set = cli("--rust-inputs", join(root, "inputs.json"), ".");
    assert.equal(set.status, 0, set.stderr);
    assert.deepEqual((await readLocalTrust(project)).rustInputs, good);
    // A wrong-form entry makes the answer unanswered, never partly used.
    const answers = JSON.parse(readFileSync(trustFile(), "utf8"));
    const entry = answers.checkouts[realpathSync(project)];
    writeFileSync(
      trustFile(),
      JSON.stringify({
        ...answers,
        checkouts: {
          [realpathSync(project)]: { ...entry, rustInputs: { version: 9 } },
        },
      }),
    );
    assert.equal(await readLocalTrust(project), undefined);
    writeFileSync(trustFile(), JSON.stringify(answers));
    const cleared = cli("--rust-inputs", "none", ".");
    assert.equal(cleared.status, 0, cleared.stderr);
    assert.equal((await readLocalTrust(project)).rustInputs, undefined);
    cli("--rust-inputs", join(root, "inputs.json"), ".");
    // Revoking the trust answer removes the declaration with it.
    await revokeTrust(project);
    assert.equal(await readLocalTrust(project), undefined);
  });
});

test("C-109: the command's warm freshness and checkpoint follow the declaration and its bytes", async () => {
  await scratch(async (root) => {
    const fx = gitlinkFixture(root);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      metadata: metadata(),
    });
    const saved = { ...process.env };
    Object.assign(
      process.env,
      environment(tools, {
        PATH: `${dirname(tools.runs)}${delimiter}/usr/bin${delimiter}/bin`,
      }),
    );
    try {
      await initializeWorkspace(fx.project, undefined, { trust: "trusted" });
      await writeRustInputs(fx.project, fx.declaration);
      const go = (command, extra = {}) =>
        executeGraph({ command, root: fx.project, ...extra });
      const cold = await go("index");
      assert.equal(
        cold.toolchain.rust.state,
        "used",
        JSON.stringify(cold.toolchain),
      );
      assert.equal(cold.toolchain.rust.inputs.gitlinks[0].commit, fx.commit);
      const warm = await go("index");
      assert.equal(warm.toolchain.rust.state, "used");
      assert.equal(runs(tools), 1);
      // An edited declared byte: the warm key changes, the next query does
      // not reuse the answer, and the explicit index reports why.
      const lib = join(fx.files, "src", "lib.rs");
      writeFileSync(lib, "pub fn edited() {}\n");
      const query = await go("search", { args: ["caller"] });
      assert.equal(query.toolchain.rust.state, "stale");
      const next = await go("index");
      assert.equal(next.toolchain.rust.state, "unavailable");
      assert.match(next.toolchain.rust.reason, /contents do not match commit/);
      assert.equal(runs(tools), 1);
      writeFileSync(lib, "pub fn child() {}\n");
      const restored = await go("index");
      assert.equal(restored.toolchain.rust.state, "used");
      assert.equal(restored.toolchain.rust.key, cold.toolchain.rust.key);
      // Removing the declaration changes the checkpoint and the key.
      await writeRustInputs(fx.project, undefined);
      const plain = await go("index");
      assert.equal(plain.toolchain.rust.inputs, undefined);
      assert.notEqual(plain.toolchain.rust.key, cold.toolchain.rust.key);
    } finally {
      for (const key of Object.keys(process.env))
        if (!(key in saved)) delete process.env[key];
      Object.assign(process.env, saved);
    }
  });
});

function spawnSyncNode(args, cwd) {
  const result = spawnSync(process.execPath, args, {
    cwd,
    encoding: "utf8",
    env: process.env,
  });
  return result;
}
