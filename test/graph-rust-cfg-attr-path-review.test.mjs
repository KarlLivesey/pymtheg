// SPDX-License-Identifier: MIT
// C-57, the Sol review of eb77db7b: the reviewer's fixtures, each with the
// target Cargo builds (checked against `cargo check` per feature set when
// the fixtures were written). `candidate`: the configurations disagree, so
// the link is never one definite target; a file name: the one definite
// target; `unresolved`: no build defines it.
import "./isolated-config.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  indexProject,
  LanguageRegistry,
  SqliteGraphStore,
} from "../dist/graph/index.js";
import rust from "../dist/graph/languages/rust/index.js";

const CARGO =
  '[package]\nname = "cfg_review"\nversion = "0.0.0"\nedition = "2021"\n\n[features]\nfast = ["included"]\nincluded = []\nthird = []\n';
const attr = (condition, path) =>
  `#[cfg_attr(${condition}, path = "${path}")]\n`;
const cfg = (condition) => `#[cfg(${condition})]\n`;
const f = (n) =>
  `pub fn pick() -> u8 { ${n} }\n#[path = "common.rs"]\npub mod shared;\n`;
const caller = (condition = "") =>
  "pub fn call() -> u8 {\n" +
  (condition ? cfg(condition) : "") +
  "{ return super::pick(); }\n" +
  (condition ? cfg(`not(${condition})`) + "{ 0 }\n" : "") +
  "}\n";
const route = (a, b, site, nested = false) => ({
  "src/lib.rs":
    (nested
      ? cfg('not(all(feature = "fast", not(feature = "included")))') +
        "pub mod outer {\n"
      : "") +
    attr(a, nested ? "src_switch/fast.rs" : "switch/fast.rs") +
    attr(b, nested ? "src_switch/slow.rs" : "switch/slow.rs") +
    "pub mod choice;\n" +
    (nested ? "}\n" : ""),
  [nested ? "src/outer/src_switch/fast.rs" : "src/switch/fast.rs"]: f(1),
  [nested ? "src/outer/src_switch/slow.rs" : "src/switch/slow.rs"]: f(2),
  [nested ? "src/outer/src_switch/common.rs" : "src/switch/common.rs"]:
    caller(site),
});
const fast = 'feature = "fast"';
const included = 'feature = "included"';
const third = 'feature = "third"';
const Linux = 'target_os = "linux"';

/** name → [files, expected]. */
const CASES = {
  ambiguous: [route(fast, `not(${fast})`, ""), "candidate"],
  "any-all-not": [
    route(
      `any(${fast}, ${third})`,
      `all(not(${fast}), not(${third}))`,
      `all(${included}, not(${third}))`,
    ),
    "candidate",
  ],
  "nested-before-contradiction": [
    route(
      `any(${fast}, ${third})`,
      `all(not(${fast}), not(${third}))`,
      `all(not(${fast}), not(${third}))`,
      true,
    ),
    "slow.rs",
  ],
  "cargo-feature-implication": [
    route(fast, `not(${fast})`, included),
    "candidate",
  ],
  "platform-arch": [
    route(
      'all(unix, target_arch = "x86_64")',
      'not(all(unix, target_arch = "x86_64"))',
      'all(unix, target_arch = "x86_64", target_family = "unix")',
    ),
    "fast.rs",
  ],
  "family-overlap": [
    route(Linux, 'target_family = "unix"', "unix"),
    "candidate",
  ],
  "test-debug": [
    route(
      "any(test, debug_assertions)",
      "all(not(test), not(debug_assertions))",
      "all(not(test), not(debug_assertions))",
    ),
    "slow.rs",
  ],
  "fallback-third": [
    {
      "src/lib.rs":
        "pub fn pick() -> u8 { 3 }\n" +
        attr(fast, "switch/fast.rs") +
        attr(`not(${fast})`, "switch/slow.rs") +
        "pub mod choice;\n",
      "src/switch/fast.rs": f(1),
      "src/switch/slow.rs": f(2),
      "src/choice.rs":
        'pub use super::pick;\n#[path = "switch/common.rs"] pub mod shared;\n',
      "src/switch/common.rs": caller(fast),
    },
    "fast.rs",
  ],
  // Item 3: a conditional path naming the ordinary file keeps the default
  // placement (embassy-nrf/src/lib.rs has this shape).
  "fallback-alias": [
    {
      "src/lib.rs":
        "pub fn pick() -> u8 { 3 }\n" +
        cfg(`not(${third})`) +
        attr(fast, "imp.rs") +
        "pub mod imp;\n" +
        cfg(third) +
        'pub mod backend {\npub fn pick() -> u8 { 1 }\n#[path = "../imp.rs"] pub mod imp;\n}\n',
      "src/backend/.keep": "",
      "src/imp.rs": caller(`not(${fast})`),
    },
    "candidate",
  ],
  // Item 2: the first active `path` wins.
  "overlap-failed": [
    {
      "src/lib.rs":
        attr(Linux, "linux.rs") +
        attr("unix", "unix.rs") +
        attr("not(unix)", "other.rs") +
        "pub mod imp;\n" +
        cfg(Linux) +
        "pub fn call() -> u8 { imp::pick() }\n",
      "src/linux.rs": "pub fn pick() -> u8 { 1 }\n",
      "src/unix.rs": "pub fn pick( {\n",
      "src/other.rs": "pub fn pick() -> u8 { 3 }\n",
    },
    "linux.rs",
  ],
  "explicit-last": [
    {
      "src/lib.rs":
        attr(Linux, "linux.rs") +
        '#[path = "other.rs"]\npub mod imp;\n' +
        cfg(Linux) +
        "pub fn call() -> u8 { imp::pick() }\n",
      "src/linux.rs": "pub fn pick() -> u8 { 1 }\n",
      "src/other.rs": "pub fn pick( {\n",
    },
    "linux.rs",
  ],
  "overlap-macro": [
    {
      "src/lib.rs":
        "#![allow(unused_attributes)]\n#[macro_use]\n" +
        attr(Linux, "linux.rs") +
        attr("unix", "unix.rs") +
        "mod imp;\n" +
        cfg(`all(unix, ${Linux})`) +
        "const _: [(); 7] = [(); pick!()];\n" +
        cfg(`all(unix, ${Linux})`) +
        "pub fn caller() -> u8 { pick!() }\n",
      "src/linux.rs": "macro_rules! pick { () => { 7 }; }\n",
      "src/unix.rs": "macro_rules! pick { () => { 9 }; }\n",
      "src/imp.rs": "",
    },
    "linux.rs",
  ],
  "missing-fast-member": [
    {
      "src/lib.rs":
        attr(fast, "fast.rs") +
        attr(`not(${fast})`, "slow.rs") +
        "pub mod imp;\n" +
        cfg(fast) +
        "pub fn caller() -> u8 { imp::pick() }\n",
      "src/fast.rs": "pub fn other() -> u8 { 1 }\n",
      "src/slow.rs": "pub fn pick() -> u8 { 2 }\n",
    },
    "unresolved",
  ],
  // Item 4: the inactive readable file supplies no definite target.
  "aliased-fast-member": [
    {
      "src/lib.rs":
        "pub fn pick() -> u8 { 3 }\n" +
        attr(fast, "fast.rs") +
        attr(`not(${fast})`, "slow.rs") +
        "pub mod imp;\n" +
        cfg(fast) +
        "pub fn caller() -> u8 { imp::pick() }\n",
      "src/fast.rs": "pub use crate::pick;\n",
      "src/slow.rs": "pub fn pick() -> u8 { 2 }\n",
    },
    "lib.rs",
  ],
  "gated-macro": [
    {
      "src/lib.rs":
        "#[macro_use]\n" +
        attr(fast, "fast.rs") +
        attr(`not(${fast})`, "slow.rs") +
        "mod imp;\n" +
        cfg(fast) +
        "pub fn caller() -> u8 { pick!() }\n",
      "src/fast.rs": "macro_rules! pick { () => { 7 }; }\n",
      "src/slow.rs": "macro_rules! pick { () => { 9 }; }\n",
    },
    "fast.rs",
  ],
  // The embassy-nrf crypto/pka shape: one alternative defines the function,
  // the other re-exports it from a child module; every build has one.
  "reexporting-alternative": [
    {
      "src/lib.rs":
        attr(fast, "fast.rs") +
        attr(third, "other/mod.rs") +
        "mod hw;\npub fn caller() -> u8 { hw::pick() }\n",
      "src/fast.rs": "pub(super) fn pick() -> u8 { 1 }\n",
      "src/other/mod.rs": "mod e;\npub(super) use e::pick;\n",
      "src/other/e.rs": "pub(crate) fn pick() -> u8 { 2 }\n",
    },
    "candidate-both",
  ],
  // The same, while a second crate (embassy-boot's fuzz crate) reaches a
  // file only by a guessed `#[path]` placement (`..` in the path), and that
  // guess places `src/other/e.rs` under it too. The guess is the fuzz
  // crate's alone and does not make `pick` uncertain in this crate.
  "guessed-placement-in-another-crate": [
    {
      "src/lib.rs":
        attr(fast, "fast.rs") +
        attr(third, "other/mod.rs") +
        "mod hw;\npub fn caller() -> u8 { hw::pick() }\n",
      "src/fast.rs": "pub(super) fn pick() -> u8 { 1 }\n",
      "src/other/mod.rs": "mod e;\npub(super) use e::pick;\n",
      "src/other/e.rs": "pub(crate) fn pick() -> u8 { 2 }\n",
      "fuzz/Cargo.toml":
        '[package]\nname = "fuzz"\nversion = "0.0.0"\nedition = "2021"\n',
      "fuzz/src/lib.rs": '#[path = "../../tools/e.rs"]\npub mod e;\n',
      "tools/e.rs": "pub fn helper() {}\n",
    },
    "candidate-both",
  ],
  disjunction: [
    {
      "src/lib.rs":
        "#[macro_use]\n" +
        attr(fast, "fast.rs") +
        attr(`all(not(${fast}), ${third})`, "fast.rs") +
        "mod imp;\n" +
        cfg(`all(not(${fast}), ${third})`) +
        "pub fn caller() -> u8 { pick!() }\n",
      "src/fast.rs": "macro_rules! pick { () => { 7 }; }\n",
      "src/imp.rs": "",
    },
    "fast.rs",
  ],
};

async function write(dir, files) {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  }
}
async function scratch(use) {
  const dir = await mkdtemp(join(tmpdir(), "pymtheg-c57r-"));
  try {
    return await use(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
async function indexInto(dir, storePath) {
  const store = new SqliteGraphStore(storePath, "c57r");
  try {
    const report = await indexProject(dir, new LanguageRegistry([rust]), store);
    const symbols = new Map(store.findSymbols().map((s) => [s.id, s]));
    const links = store
      .links()
      .filter(
        (l) =>
          ["super::pick", "imp::pick", "hw::pick", "pick"].includes(
            l.targetName,
          ) && ["calls", "macros"].includes(l.kind),
      );
    return { report, links, symbols };
  } finally {
    store.close();
  }
}
const outcome = (g, l) =>
  l.resolution === "resolved"
    ? (g.symbols.get(l.targetId)?.file.split("/").at(-1) ?? "?")
    : l.resolution === "ambiguous"
      ? "candidate"
      : "unresolved";

for (const [name, [files, expected]] of Object.entries(CASES))
  test(`C-57 review fixture ${name}: ${expected}`, async () => {
    await scratch(async (dir) => {
      await write(join(dir, "p"), { "Cargo.toml": CARGO, ...files });
      const g = await indexInto(join(dir, "p"), join(dir, "g.sqlite"));
      assert.ok(g.links.length, "the fixture's call is a link");
      const seen = g.links.map((l) => `${l.file} ${outcome(g, l)}`);
      for (const l of g.links)
        if (expected === "candidate")
          // Never one definite target: the configurations disagree.
          assert.notEqual(l.resolution, "resolved", seen.join("; "));
        else if (expected === "candidate-both")
          // Both alternatives give it: a candidate set (never unresolved).
          assert.equal(l.resolution, "ambiguous", seen.join("; "));
        else if (expected === "unresolved")
          assert.notEqual(l.resolution, "resolved", seen.join("; "));
        else assert.equal(outcome(g, l), expected, seen.join("; "));
    });
  });

test("C-57 review item 1: a store whose Rust files were parsed by an earlier module version is re-parsed (pathAlternatives regenerated)", async () => {
  await scratch(async (dir) => {
    const project = join(dir, "p");
    await write(project, {
      "Cargo.toml": CARGO,
      "src/lib.rs":
        "#[macro_use]\n" +
        attr(fast, "fast.rs") +
        attr(`not(${fast})`, "slow.rs") +
        "mod choice;\npub fn call() -> u8 { pick!() }\n",
      "src/fast.rs": "macro_rules! pick { () => { 7 }; }\n",
      "src/slow.rs": "macro_rules! pick { () => { 9 }; }\n",
    });
    const storePath = join(dir, "g.sqlite");
    await indexInto(project, storePath);
    // As the preceding Rust module (version 52) stored it: no pathAlternatives.
    assert.notEqual(rust.version, "52");
    const db = new DatabaseSync(storePath);
    db.exec(
      "UPDATE graph_files SET body = json_set(body, '$.version', '52') WHERE json_extract(body, '$.module') = 'rust'",
    );
    db.exec(
      "UPDATE graph_symbols SET body = json_remove(body, '$.data.pathAlternatives')",
    );
    db.close();
    const again = await indexInto(project, storePath);
    // Every Rust file is indexed again, none reused as unchanged.
    assert.ok(again.report.indexed > 0, JSON.stringify(again.report));
    assert.equal(again.report.unchanged, 0, JSON.stringify(again.report));
    const call = again.links.find((l) => l.kind === "macros");
    assert.notEqual(call?.resolution, "resolved", JSON.stringify(call));
  });
});

// embassy-nrf's `usb` shape: `not(x)` names the ordinary file, under an
// outer `#[cfg]`. The ordinary file's own default route is taken by no
// build, so it is no place of the file, and the file's locals resolve.
test("C-57: a default route no build takes is no place (locals in usb/mod.rs resolve)", async () => {
  await scratch(async (dir) => {
    const project = join(dir, "p");
    await write(project, {
      "Cargo.toml": CARGO,
      "src/lib.rs":
        "#[macro_use]\nmod fmt;\n" +
        cfg(`any(${third}, ${fast})`) +
        attr(fast, "usb/usbhs.rs") +
        attr(`not(${fast})`, "usb/mod.rs") +
        "pub mod usb;\n",
      "src/fmt.rs": "macro_rules! debug {\n    ($($x:tt)*) => {};\n}\n",
      "src/usb/mod.rs":
        "pub mod vbus_detect;\nuse self::vbus_detect::Vbus;\npub struct Bus { pub v: Vbus }\nimpl Bus {\n" +
        "    pub fn set(&mut self, n: u32, enabled: bool) -> u32 {\n" +
        "        let i = n;\n        let mask = 1 << i;\n" +
        '        debug!("set {}", enabled);\n        let mut was = false;\n' +
        "        let mut f = |w: u32| { was = (w & mask) != 0; if enabled { w | mask } else { w } };\n" +
        "        f(i)\n    }\n}\n",
      "src/usb/usbhs.rs":
        "pub mod vbus_detect;\npub fn f(n: u32) -> u32 { n }\n",
      "src/usb/vbus_detect.rs": "pub struct Vbus;\n",
    });
    const store = new SqliteGraphStore(join(dir, "g.sqlite"), "c57r");
    try {
      await indexProject(project, new LanguageRegistry([rust]), store);
      const locals = store
        .linksForFile("src/usb/mod.rs")
        .filter((l) => l.kind === "values");
      assert.ok(locals.length >= 3, JSON.stringify(locals));
      for (const l of locals)
        assert.equal(l.resolution, "resolved", JSON.stringify(l));
    } finally {
      store.close();
    }
  });
});

test("C-57: a child of a cfg_attr(path) file keeps its parent's placement (fast/fs.rs never binds slow/fs.rs)", async () => {
  await scratch(async (dir) => {
    const project = join(dir, "p");
    await write(project, {
      "Cargo.toml": CARGO,
      "src/lib.rs":
        attr(fast, "fast/mod.rs") +
        attr(`not(${fast})`, "slow/mod.rs") +
        "pub mod backend;\npub mod helpers;\n",
      "src/helpers.rs": "pub fn helper() -> u8 { 1 }\n",
      "src/fast/mod.rs": "pub mod fs;\n",
      "src/slow/mod.rs": "pub mod fs;\n",
      "src/fast/fs.rs":
        "use std::fs::File;\nuse crate::helpers::helper;\n" +
        "pub fn open() -> Option<File> { None }\n" +
        "pub fn run() -> u8 { helper() }\n",
      "src/slow/fs.rs":
        "pub struct File;\npub fn open() -> Option<File> { None }\n" +
        "pub fn helper() -> u8 { 2 }\npub fn run() -> u8 { helper() }\n",
    });
    const store = new SqliteGraphStore(join(dir, "g.sqlite"), "c57r");
    try {
      await indexProject(project, new LanguageRegistry([rust]), store);
      const symbols = new Map(store.findSymbols().map((s) => [s.id, s]));
      const target = (l) =>
        l.resolution === "resolved"
          ? symbols.get(l.targetId)?.file
          : l.resolution;
      const named = (file, name, kind) => {
        const found = store
          .linksForFile(file)
          .filter((l) => l.targetName === name && l.kind === kind);
        assert.ok(found.length, `${file} ${kind} ${name}`);
        return found;
      };
      // Cargo with --features fast: std's File and helpers.rs's helper.
      for (const l of named("src/fast/fs.rs", "File", "types"))
        assert.equal(target(l), "library", JSON.stringify(l));
      for (const l of named("src/fast/fs.rs", "helper", "calls"))
        assert.equal(target(l), "src/helpers.rs", JSON.stringify(l));
      // Without it: slow/fs.rs's own File and helper.
      for (const l of named("src/slow/fs.rs", "File", "types"))
        assert.equal(target(l), "src/slow/fs.rs", JSON.stringify(l));
      for (const l of named("src/slow/fs.rs", "helper", "calls"))
        assert.equal(target(l), "src/slow/fs.rs", JSON.stringify(l));
    } finally {
      store.close();
    }
  });
});
