// SPDX-License-Identifier: MIT
// The Rust toolchain route's test harness: a controlled fake rust-analyzer,
// cargo and rustc that emit fixed SCIP answers, and the small "gates"
// project whose links they answer. No helper asserts a time; a hang is ended
// by the index's signal or a controlled clock after a readiness handshake.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  watch,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import {
  indexProject,
  languageRegistry,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import rust from "../dist/graph/languages/rust/index.js";
import { toolchainState } from "../dist/graph/command-toolchain.js";
import { queryGraph } from "../dist/graph/command-queries.js";
import { initializeWorkspace } from "../dist/project/workspace.js";
import { trustFile } from "../dist/project/local-trust.js";
import * as graphStore from "../dist/graph/store.js";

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
export function encodeScip(documents) {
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
export function at(text, context, name, nth = 0) {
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
export function fakeToolchain(dir, behaviour) {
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
    started: join(dir, "started.txt"),
    ready: join(dir, "ready.txt"),
    ...behaviour,
  };
  writeFileSync(join(dir, "behaviour.json"), JSON.stringify(full));
  const head = `#!${process.execPath}\nconst fs = require("fs"), path = require("path");\nconst b = JSON.parse(fs.readFileSync(path.join(__dirname, "behaviour.json"), "utf8"));\nconst a = process.argv.slice(2);\nfs.appendFileSync(b.processCalls, path.basename(process.argv[1]) + " " + a[0] + "\\n");\n// A handshake file appears whole (written aside, then renamed): a watcher that sees it reads the pid.\nconst mark = (file) => { fs.writeFileSync(file + ".partial", String(process.pid)); fs.renameSync(file + ".partial", file); };\n`;
  const scripts = {
    rustc: `if (a[0] === "--print") { console.log(b.sysroot); process.exit(0); }
if (a[0] === "-vV") {
  console.log("rustc 1.98.1 (fake)\\nbinary: rustc\\ncommit-hash: " + (b.rustcCommit ?? "0000") + "\\nhost: x86_64-unknown-linux-gnu\\nrelease: 1.98.1"); process.exit(0);
}
process.exit(2);`,
    cargo: `if (a[0] === "-vV") { console.log("cargo 1.98.1 (fake)\\nrelease: 1.98.1"); process.exit(0); }
if (a[0] === "-Zunstable-options" && a[1] === "config") { console.error("error: config value \`build.target\` is not set"); process.exit(101); }
if (a[0] === "rustc" && a.includes("--print")) { console.log(["debug_assertions", 'target_os="linux"'].join("\\n")); process.exit(0); }
if (a[0] === "metadata") {
  fs.writeFileSync(path.join(__dirname, "cargo-args.json"), JSON.stringify(a));
  if (!b.metadata) { console.error("error: failed to get \`dep\` as a dependency (offline)"); process.exit(101); }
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
  fs.writeFileSync(b.seen, JSON.stringify({ cwd: process.cwd(), env: process.env, config: JSON.parse(fs.readFileSync(a[a.indexOf("--config-path") + 1], "utf8")),
    files: fs.readdirSync(process.cwd(), { recursive: true }).map(String).sort(), lib: fs.existsSync("src/lib.rs") ? fs.readFileSync("src/lib.rs", "utf8") : null,
    manifest: fs.existsSync("Cargo.toml") ? fs.readFileSync("Cargo.toml", "utf8") : null }));
  if (b.hang) { mark(b.started); if (b.alive) fs.openSync(b.alive, "w"); mark(b.ready); setInterval(() => {}, 1000); return; }
  if (b.scipExit) { console.error("error: the fake scip failed"); process.exit(b.scipExit); }
  for (const o of b.buildOutputs ?? []) {
    const d = path.join(process.env.CARGO_TARGET_DIR, b.triple ?? "", "debug", "build", o.dir);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, "invoked.timestamp"), "");
    if (o.output) fs.writeFileSync(path.join(d, "output"), "");
  }
  // The all-features pass gets its own index when the test gives one.
  const all = JSON.parse(fs.readFileSync(a[a.indexOf("--config-path") + 1], "utf8")).cargo?.features === "all";
  fs.copyFileSync(all && b.scipAll ? b.scipAll : b.scip, a[a.indexOf("--output") + 1]);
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
export function ready(path, running) {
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
export const runs = (tools) =>
  existsSync(tools.runs)
    ? readFileSync(tools.runs, "utf8").split("\n").filter(Boolean).length
    : 0;

// ---------------------------------------------------------------- the gate project

export const GATES = {
  "Cargo.toml":
    '[package]\nname = "gates"\nversion = "0.1.0"\nedition = "2021"\n',
  "Cargo.lock":
    'version = 4\n\n[[package]]\nname = "gates"\nversion = "0.1.0"\n',
  "src/lib.rs": `pub mod a;
pub mod b;
pub mod w;

pub fn caller(things: Vec<a::Thing>) {
    Iterator::for_each(things.iter(), |t| t.go());
    a::helper();
}

#[cfg(feature = "extra")]
pub fn gated(things: Vec<a::Thing>) {
    Iterator::for_each(things.iter(), |t| t.go());
}

pub fn variant(things: Vec<b::Other>) {
    Iterator::for_each(things.iter(), |o| o.run());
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
use crate::b::helper as later;
`,
  // Sol review of 3d7fe37e, item 2: an item under an attribute macro the
  // route cannot see through, in its own module.
  "src/w.rs": `use crate::a;

#[external_attr]
pub fn wrapped(things: Vec<a::Thing>) {
    Iterator::for_each(things.iter(), |t| t.go());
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
export const sym = (path) => `rust-analyzer cargo gates 0.1.0 ${path}`;
export const GO = sym("a/impl#[Thing]go().");
export const metadata = (extra = {}) => ({
  packages: [
    {
      id: "gates 0.1.0",
      name: "gates",
      version: "0.1.0",
      ...(extra.manifest ? { manifest_path: extra.manifest } : {}),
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
export function gateScip(answer = [GO], overrides = {}) {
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
      ...(overrides.later
        ? [[...at(lib, "helper as later", "helper"), overrides.later, false]]
        : []),
    ],
    // Every module of the crate is indexed, as rust-analyzer would.
    "src/w.rs": overrides.wrapped
      ? [[...at(GATES["src/w.rs"], "t.go()", "go"), overrides.wrapped, false]]
      : [],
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
    ...overrides.docs,
  };
  return encodeScip(docs);
}

export function writeProject(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

/**
 * An environment with a Cargo cache of this test's own. The route refuses a
 * run during which its Cargo cache changed, so a real-tool test must not
 * share one that other tests write; it is passed to the index, never set
 * for the whole process.
 */
export async function ownCargoHome(t) {
  const home = await mkdtemp(join(tmpdir(), "pym-test-cargo-home-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  return { ...process.env, CARGO_HOME: home };
}

export async function scratch(use) {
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
export async function index(project, work, options = {}) {
  const store = openSqliteGraphStore(
    join(
      work,
      options.store ?? `graph-${Math.random().toString(36).slice(2)}.sqlite`,
    ),
    "tc",
  );
  try {
    const report = await indexProject(
      project,
      languageRegistry([rust]),
      graphStore.graphStorage(store),
      {
        toolchainDirectory: join(
          work,
          options.toolchainDirectory ?? "toolchain",
        ),
        environment: options.environment,
        ...(options.rustInputs ? { rustInputs: options.rustInputs } : {}),
        ...(options.rustAllFeatures ? { rustAllFeatures: true } : {}),
        ...(options.toolchains === null
          ? {}
          : { toolchains: options.toolchains ?? { rust: true } }),
        signal: options.signal ?? new AbortController().signal,
      },
    );
    const symbols = new Map(
      graphStore.findSymbols(store).map((s) => [s.id, s]),
    );
    const links = graphStore.links(store).map((link) => ({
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
        graphStore.toolchainLinkCounts(store, "rust"),
      ).rust,
    };
  } finally {
    graphStore.close(store);
  }
}
export const note = (report, status) =>
  report.toolchains?.find((n) => n.note.status === status)?.note;
export const goLinks = (dump) =>
  dump.links.filter(
    (l) =>
      l.file === "src/lib.rs" && l.kind === "calls" && l.targetName === "t.go",
  );
export const environment = (tools, extra = {}) => ({
  PATH: dirname(tools.runs),
  HOME: join(dirname(tools.runs), "home"),
  CARGO_HOME: join(dirname(tools.runs), "cargo-home"),
  ...extra,
});

/** A link the route decided, by its written name. */
export const decidedLink = (dump, name) =>
  dump.links.find((l) => l.targetName === name && l.data?.toolchain);
export async function gateCase(answer, overrides = {}, behaviour = {}) {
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
    return {
      dump,
      caller,
      gated,
      join: note(dump.report, "available")?.join ?? {},
      decided: note(dump.report, "merged")?.decided ?? {},
    };
  });
}

/** Path, size and content of every file under a directory. */
/** Every path under `dir` with its size and content digest, so a changed
 * tree names the paths that changed. */
export function treeContents(dir) {
  const lines = [];
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const info = statSync(p);
      const rel = p.slice(dir.length + 1);
      if (info.isDirectory()) {
        lines.push(`${rel}/`);
        walk(p);
      } else
        lines.push(
          `${rel} ${info.size} ${createHash("sha256").update(readFileSync(p)).digest("hex")}`,
        );
    }
  };
  walk(dir);
  return lines;
}

/** Every stored link row, whole data included, in stored key order. */
export const rowsOf = (dump) =>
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
export const sameRows = (warm, cold) => {
  const a = rowsOf(warm),
    b = rowsOf(cold);
  assert.equal(a.size, b.size);
  for (const [id, row] of b) assert.equal(a.get(id), row, id);
};

export async function withTrustedTools(root, behaviour, setup, use) {
  const project = join(root, "project");
  writeProject(project, GATES);
  setup?.(project);
  const scip = join(root, "answer.scip");
  writeFileSync(scip, gateScip());
  const tools = fakeToolchain(join(root, "tools"), {
    scip,
    metadata: metadata(),
    ...behaviour,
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
