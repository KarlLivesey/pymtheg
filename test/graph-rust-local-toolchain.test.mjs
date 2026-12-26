// SPDX-License-Identifier: MIT
import "./isolated-config.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { executeGraph } from "../dist/graph/commands.js";
import {
  boundedRecord,
  MACRO_PROTOCOL,
} from "../dist/graph/languages/rust/macro-recorder.js";
import { recordedExpansions } from "../dist/graph/languages/rust/toolchain-expansions.js";
import { openSqliteGraphStore } from "../dist/graph/store.js";
import { initializeWorkspace } from "../dist/project/workspace.js";
import { storagePath } from "../dist/storage/local.js";
import * as graphStore from "../dist/graph/store.js";

const cli = fileURLToPath(new URL("../dist/cli/main.js", import.meta.url));
const haveTools = ["cargo", "rust-analyzer"].every((tool) =>
  (process.env.PATH ?? "")
    .split(delimiter)
    .some((dir) => dir && existsSync(join(dir, tool))),
);

test(
  "real Rust locals keep precise anchors across warm, edit and route-off",
  { skip: !haveTools },
  async (t) => {
    const work = await mkdtemp(join(tmpdir(), "pym-local-route-"));
    t.after(() => rm(work, { recursive: true, force: true }));
    const root = join(work, "crate");
    const write = (file, text) => {
      const path = join(root, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    };
    const pkg = (name) =>
      `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2024"\n`;
    write(
      "Cargo.toml",
      pkg("binding-sites") +
        '[dependencies]\nidentity-macro = { path = "identity-macro" }\nnaming-macro = { path = "naming-macro" }\n',
    );
    // A crate with a macro of its own named like the language's.
    write(
      "naming-macro/Cargo.toml",
      pkg("naming-macro") + "[lib]\nproc-macro = true\n",
    );
    write(
      "naming-macro/src/lib.rs",
      `use proc_macro::TokenStream;
#[proc_macro_attribute]
pub fn test(_: TokenStream, item: TokenStream) -> TokenStream {
    item.to_string().parse().unwrap()
}
`,
    );
    // Whose macro is `test`? Each file is a crate of its own, all
    // under one package name, so their helpers' names differ.
    const tests = {
      "tests/plain.rs": `#[macro_use]
extern crate identity_macro;
fn plain_helper() {}
#[test]
fn plain() { plain_helper(); }
#[test]
#[identity_macro::reparsed]
fn both() { plain_helper(); }
fn outer() {
    use naming_macro::test;
    #[test]
    fn inner() { plain_helper(); }
}
fn glob() {
    use naming_macro::*;
    #[test]
    fn inner() { plain_helper(); }
}
`,
      "tests/aliased.rs": `use identity_macro::reparsed as test;
fn aliased_helper() {}
#[test]
fn aliased() { aliased_helper(); }
`,
      "tests/brought.rs": `#[macro_use]
extern crate naming_macro;
fn brought_helper() {}
#[test]
fn brought() { brought_helper(); }
`,
    };
    for (const [path, text] of Object.entries(tests)) write(path, text);
    write(
      "identity-macro/Cargo.toml",
      pkg("identity-macro") + "[lib]\nproc-macro = true\n",
    );
    write(
      "identity-macro/src/lib.rs",
      `use proc_macro::TokenStream;
#[proc_macro_attribute]
pub fn opaque(_: TokenStream, item: TokenStream) -> TokenStream { item }
#[proc_macro_attribute]
pub fn emptied(_: TokenStream, item: TokenStream) -> TokenStream {
    let mut kept: Vec<_> = item.into_iter().collect();
    kept.pop();
    kept.into_iter().chain("{}".parse::<TokenStream>().unwrap()).collect()
}
#[proc_macro_attribute]
pub fn copied(_: TokenStream, item: TokenStream) -> TokenStream {
    let within = |name: &str, first: &str| {
        let body = first.parse::<TokenStream>().unwrap().into_iter().chain(item.clone());
        let body = proc_macro::Group::new(proc_macro::Delimiter::Brace, body.collect());
        format!("mod {name}").parse::<TokenStream>().unwrap().into_iter()
            .chain([proc_macro::TokenTree::Group(body)])
    };
    within("one", "use super::helper;").chain(within("two", "use super::other as helper;")).collect()
}
#[proc_macro_attribute]
pub fn reparsed(_: TokenStream, item: TokenStream) -> TokenStream {
    item.to_string().parse().unwrap()
}
// Puts the body once inside code that comes later: a condition, a macro
// call, or a function under another attribute.
fn wrapped(item: TokenStream, before: &str, around: &str, after: &str) -> TokenStream {
    let mut trees: Vec<_> = item.into_iter().collect();
    let body = TokenStream::from(trees.pop().unwrap());
    let mut inner: TokenStream = around.parse().unwrap();
    inner.extend(body);
    inner.extend(after.parse::<TokenStream>().unwrap());
    let group = proc_macro::Group::new(proc_macro::Delimiter::Brace, inner);
    let mut out: TokenStream = before.parse().unwrap();
    out.extend(trees);
    out.extend([proc_macro::TokenTree::Group(group)]);
    out
}
#[proc_macro_attribute]
pub fn conditional(_: TokenStream, item: TokenStream) -> TokenStream {
    let off = r##"#[cfg(not(feature = "runtime"))] {}"##;
    wrapped(item, "", r##"#[cfg(feature = "runtime")]"##, off)
}
// Puts the condition a body starts with over the whole body.
#[proc_macro_attribute]
pub fn widened(_: TokenStream, item: TokenStream) -> TokenStream {
    let mut trees: Vec<_> = item.into_iter().collect();
    let Some(proc_macro::TokenTree::Group(body)) = trees.pop() else { panic!() };
    let mut inner: Vec<_> = body.stream().into_iter().collect();
    let rest = inner.split_off(2);
    let block = |inner: Vec<_>| proc_macro::TokenTree::Group(
        proc_macro::Group::new(proc_macro::Delimiter::Brace, inner.into_iter().collect()));
    inner.push(block(rest));
    trees.into_iter().chain([block(inner)]).collect()
}
#[proc_macro_attribute]
pub fn tested(_: TokenStream, item: TokenStream) -> TokenStream {
    "#[cfg(test)]".parse::<TokenStream>().unwrap().into_iter().chain(item).collect()
}
// Another body in a build without tests.
#[proc_macro_attribute]
pub fn tested_apart(_: TokenStream, item: TokenStream) -> TokenStream {
    let mut out = tested(TokenStream::new(), item);
    out.extend("#[cfg(not(test))] pub fn apart() { other(); }".parse::<TokenStream>().unwrap());
    out
}
#[proc_macro_derive(Helped, attributes(helped))]
pub fn helped(_: TokenStream) -> TokenStream { TokenStream::new() }
// Gives a type's fields a derive's attribute, and a token the place of a name.
#[proc_macro_attribute]
pub fn helps(_: TokenStream, item: TokenStream) -> TokenStream {
    item.into_iter().map(|tree| match tree {
        proc_macro::TokenTree::Group(fields) if fields.delimiter() == proc_macro::Delimiter::Brace => {
            let mut inner = "#[helped]".parse::<TokenStream>().unwrap();
            inner.extend(fields.stream());
            proc_macro::TokenTree::Group(proc_macro::Group::new(fields.delimiter(), inner))
        }
        other => other,
    }).collect()
}
#[proc_macro_attribute]
pub fn borrows(_: TokenStream, item: TokenStream) -> TokenStream {
    let mut trees: Vec<_> = item.into_iter().collect();
    let Some(proc_macro::TokenTree::Group(body)) = trees.pop() else { panic!() };
    let first = body.stream().into_iter().next().unwrap().span();
    let mut inner: TokenStream = "let made = ();".parse::<TokenStream>().unwrap().into_iter()
        .map(|mut tree| { tree.set_span(first); tree }).collect();
    inner.extend(body.stream());
    trees.push(proc_macro::TokenTree::Group(proc_macro::Group::new(proc_macro::Delimiter::Brace, inner)));
    trees.into_iter().collect()
}
// Takes the attributes below it away, and gives the item back.
#[proc_macro_attribute]
pub fn takes(_: TokenStream, item: TokenStream) -> TokenStream {
    let trees: Vec<_> = item.into_iter().collect();
    let first = trees.iter().position(|tree| tree.to_string() == "pub").unwrap();
    trees.into_iter().skip(first).collect()
}
// Puts an item of its own in the body, by the name that is called there.
#[proc_macro_attribute]
pub fn shadows(_: TokenStream, item: TokenStream) -> TokenStream {
    wrapped(item, "", "fn helper() {}", "")
}
#[proc_macro_attribute]
pub fn either(_: TokenStream, item: TokenStream) -> TokenStream {
    let within = |all: &str| {
        let body = "use super::other as helper;".parse::<TokenStream>().unwrap().into_iter().chain(item.clone());
        all.parse::<TokenStream>().unwrap().into_iter()
            .chain([proc_macro::TokenTree::Group(proc_macro::Group::new(proc_macro::Delimiter::Brace, body.collect()))])
            .collect::<TokenStream>()
    };
    let mut out = "#[cfg(test)]".parse::<TokenStream>().unwrap();
    out.extend(item.clone());
    out.extend(within("#[cfg(not(test))] mod without"));
    out
}
#[proc_macro_attribute]
pub fn refusing(_: TokenStream, _: TokenStream) -> TokenStream { panic!("refused") }
#[proc_macro_attribute]
pub fn calling(_: TokenStream, item: TokenStream) -> TokenStream {
    wrapped(item, "", "crate::gated!", "")
}
#[proc_macro_attribute]
pub fn adds_emptied(_: TokenStream, item: TokenStream) -> TokenStream {
    wrapped(item, "#[identity_macro::emptied]", "", "")
}
#[proc_macro_attribute]
pub fn adds_unseen(_: TokenStream, item: TokenStream) -> TokenStream {
    wrapped(item, "#[cfg_eval]", "", "")
}
#[proc_macro_attribute]
pub fn adds_opaque(_: TokenStream, item: TokenStream) -> TokenStream {
    wrapped(item, "#[identity_macro::opaque] #[inline]", "", "")
}
`,
    );
    const file = "src/lib.rs";
    const source = `use std::{fmt as saved, io::*};
pub fn visible<T, const N: usize>(item: T) -> T {
    let saved = item;
    { let saved = N; let _ = saved; }
    saved
}

#[identity_macro::opaque]
pub fn hidden(value: u32) -> u32 { value }
pub fn helper() {}
pub fn other() {}
#[identity_macro::opaque]
#[identity_macro::opaque]
pub fn kept() { helper(); /* a kept call */ }
#[identity_macro::emptied]
pub fn emptied() { helper(); }
#[identity_macro::opaque]
#[identity_macro::emptied]
pub fn emptied_later() { helper(); }
#[identity_macro::copied]
pub fn copied() { helper(); }
#[identity_macro::reparsed]
pub fn reparsed() { helper(); }
#[macro_export]
macro_rules! gated { ($($all:tt)*) => { #[cfg(feature = "runtime")] { $($all)* } } }
#[identity_macro::conditional]
pub fn conditional() { helper(); }
#[identity_macro::calling]
pub fn calling() { helper(); }
#[identity_macro::adds_emptied]
pub fn adds_emptied() { helper(); }
#[identity_macro::adds_unseen]
pub fn adds_unseen() { helper(); }
#[identity_macro::adds_opaque]
#[cfg(not(feature = "runtime"))]
pub fn adds_opaque() { helper(); }
#[identity_macro::widened]
pub fn widened() { #[cfg(feature = "runtime")] other(); helper(); }
#[identity_macro::opaque]
pub fn conditioned() { #[cfg(not(feature = "runtime"))] other(); helper(); }
#[identity_macro::tested]
pub fn under_a_condition() { helper(); }
#[identity_macro::tested_apart]
pub fn apart() { helper(); }
#[identity_macro::either]
pub fn one_of_two() { helper(); }
#[identity_macro::borrows]
pub fn beside_a_made_token() { helper(); }
#[identity_macro::takes]
#[identity_macro::emptied]
pub fn after_one_taken() { helper(); }
#[identity_macro::shadows]
pub fn with_its_own() { helper(); }
pub struct Held;
#[identity_macro::helps]
#[derive(identity_macro::Helped)]
pub struct Holds { held: Held }
mod tested;
mod selves;
struct Kept(u32);
impl Kept {
    #[cfg(not(feature = "runtime"))]
    fn itself(&self) -> &Kept { self }
}
async fn waits(held: Kept) -> Kept {
    let again = held;
    let held = again;
    held
}
`;
    write(file, source);
    // A macro that fails where only tests are costs that file its answers.
    write(
      "src/tested.rs",
      "#[cfg(test)]\nmod tests {\n    #[identity_macro::refusing]\n    fn refused() {}\n}\n",
    );
    // The macros over the types keep the source alone from settling `Self`.
    const selves = `#[identity_macro::opaque]
pub struct Plain;
#[identity_macro::opaque]
pub struct Of<T>(pub T);
#[identity_macro::opaque]
type Other = Plain;
pub trait Made { fn made() -> Self; }
impl Plain { fn named() -> Self { Plain } }
impl<T: Made> Made for Of<T> { fn made() -> Self { Of(T::made()) } }
impl Made for Vec<Plain> { fn made() -> Self { Vec::new() } }
trait Whole: Sized { fn all(self) -> Self { self } }
impl<T> Whole for T { fn all(self) -> Self { self } }
impl Made for (Plain, Plain) { fn made() -> Self { (Plain, Plain) } }
impl Other { fn aliased() -> Self { Plain } }
#[identity_macro::opaque]
pub struct r#type;
impl r#type { fn raw() -> Self { r#type } }
#[cfg(test)]
use std::rc::Weak;
#[cfg(not(test))]
use std::sync::Weak;
impl<T> Made for Weak<T> { fn made() -> Self { Weak::new() } }
macro_rules! written { ($name:ident) => { impl Made for $name { fn made() -> Self { $name } } } }
written!(Plain);
`;
    write("src/selves.rs", selves);
    await initializeWorkspace(root, undefined, { trust: "trusted" });
    const settings = (rust) =>
      write(
        ".pymtheg/settings.json",
        JSON.stringify({
          version: 1,
          scenarios: {},
          graph: { toolchain: { rust } },
        }),
      );
    const index = () => executeGraph({ command: "index", root });
    const query = (noSync = false) =>
      executeGraph({ command: "file", root, args: [file], noSync });
    const rows = () => {
      const store = openSqliteGraphStore(storagePath(root, "graph"));
      try {
        return graphStore
          .moduleLinks(store, "rust")
          .sort((a, b) => a.id.localeCompare(b.id));
      } finally {
        graphStore.close(store);
      }
    };
    const symbolNames = () => {
      const store = openSqliteGraphStore(storagePath(root, "graph"));
      try {
        return new Map(
          graphStore.findSymbols(store).map((s) => [s.id, s.name]),
        );
      } finally {
        graphStore.close(store);
      }
    };
    settings(false);
    assert.equal((await index()).sync.complete, true);
    const bare = rows();
    settings(true);
    const cold = await index();
    if (
      cold.toolchain?.rust?.state === "unavailable" &&
      /rust-src|--version/.test(cold.toolchain.rust.reason)
    ) {
      t.skip("pinned Rust analyzer components unavailable");
      return;
    }
    assert.equal(
      cold.toolchain.rust.state,
      "used",
      JSON.stringify(cold.toolchain.rust),
    );
    assert.deepEqual(cold.toolchain.rust.degraded, [
      "src/tested.rs: proc macro failed to expand: refusing in .: refused",
    ]);
    const used = rows();
    const shadows = used.filter(
      (l) => l.file === file && l.targetName === "saved" && l.kind === "values",
    );
    assert.equal(shadows.length, 2);
    assert.ok(
      shadows.every(
        (l) =>
          l.resolution === "resolved" &&
          l.data.toolchain?.origin === "toolchain",
      ),
    );
    assert.equal(shadows[0].targetId, shadows[1].targetId);
    assert.notEqual(
      shadows[0].data.localBinding.start,
      shadows[1].data.localBinding.start,
    );
    assert.ok(shadows.some((l) => l.data.toolchain.from === "unresolved"));
    for (const l of shadows) {
      const sourceOnly = bare.find((b) => b.id === l.id);
      assert.deepEqual(l.data.localBinding, sourceOnly.data.localBinding);
      if (l.data.toolchain.routeOff)
        assert.deepEqual(l.data.toolchain.routeOff, sourceOnly.data);
    }
    const opaque = used.find(
      (l) => l.file === file && l.targetName === "value" && l.kind === "values",
    );
    // A parameter of an async fn is what its body names, up to a `let` of
    // that name; `self` is its parameter under a condition too.
    assert.deepEqual(
      used
        .filter(
          (l) =>
            l.file === file &&
            l.kind === "values" &&
            ["held", "again", "self"].includes(l.targetName),
        )
        .sort((a, b) => a.range.start - b.range.start)
        .map((l) => [
          l.targetName,
          bare.find((b) => b.id === l.id).resolution,
          l.resolution,
          source.slice(l.data.localBinding?.start).split(/[;:)]/)[0],
        ]),
      // The name, without and with the toolchain, and what it is bound by.
      [
        ["self", "resolved", "resolved", "self"],
        ["held", "unresolved", "resolved", "held"],
        ["again", "unresolved", "resolved", "again = held"],
        ["held", "unresolved", "resolved", "held = again"],
      ],
    );
    // An attribute macro that gives a written name back once keeps its
    // answer, also under `#[cfg(test)]`; one that drops, copies or rebuilds the
    // name does not, nor one that puts it under another condition, in a macro call
    // or under an attribute that does not keep it, or twice, nor one that has
    // other code for a build without `test`.
    assert.equal(opaque.data.toolchain?.origin, "toolchain");
    const calls = used.filter(
      (l) => l.file === file && l.targetName === "helper" && l.kind === "calls",
    );
    assert.deepEqual(
      calls
        .sort((a, b) => a.range.start - b.range.start)
        .map((l) => l.data.toolchainOutcome ?? l.data.toolchain?.origin),
      [
        "toolchain",
        ...Array(8).fill("withheld:opaque-expansion"),
        "toolchain",
        "withheld:opaque-expansion",
        "toolchain",
        "toolchain",
        "withheld:opaque-expansion",
        "withheld:opaque-expansion",
        "toolchain",
        "toolchain",
        "withheld:opaque-expansion",
      ],
    );
    const held = used.find(
      (l) => l.kind === "types" && l.targetName === "Held",
    );
    assert.equal(held.data.toolchain?.origin, "toolchain");
    // `Self` is the type its impl is written for: not a parameter, a tuple,
    // an alias, a trait's implementor or an impl that a macro writes.
    const nameOf = (l) =>
      l.targetId
        ? symbolNames().get(l.targetId)
        : l.libraries?.map((library) => library.symbol).join();
    assert.deepEqual(
      used
        .filter((l) => l.file === "src/selves.rs" && l.targetName === "Self")
        .sort((a, b) => a.range.start - b.range.start)
        .map((l) => [
          selves.slice(0, l.range.start).split("\n").at(-1).split(" {")[0],
          nameOf(l),
          bare.find((b) => b.id === l.id).resolution,
        ]),
      [
        ["pub trait Made", undefined, "unresolved"],
        ["impl Plain", "Plain", "unresolved"],
        ["impl<T: Made> Made for Of<T>", "Of", "unresolved"],
        ["impl Made for Vec<Plain>", "vec::Vec", "unresolved"],
        ["trait Whole: Sized", undefined, "unresolved"],
        ["impl<T> Whole for T", undefined, "unresolved"],
        ["impl Made for (Plain, Plain)", undefined, "unresolved"],
        ["impl Other", undefined, "unresolved"],
        ["impl r#type", "type", "unresolved"],
        // The header's name is another type in another build.
        ["impl<T> Made for Weak<T>", undefined, "unresolved"],
      ],
    );
    // An attribute leaves its item as written where rust-analyzer names the
    // language's own macro at it, not another one of the same name.
    assert.deepEqual(
      Object.keys(tests).map((path) =>
        used
          .filter((l) => l.file === path && l.kind === "calls")
          .sort((a, b) => a.range.start - b.range.start)
          .map((l) => l.data.toolchainOutcome ?? l.data.toolchain?.origin),
      ),
      [
        ["toolchain", ...Array(3).fill("withheld:opaque-expansion")],
        ["withheld:opaque-expansion"],
        ["withheld:opaque-expansion"],
      ],
    );
    // A recording over its limit says so and proves nothing.
    const log = join(work, "expansions.jsonl");
    const record = boundedRecord((line) => appendFileSync(log, line), {
      records: 1,
      bytes: 1000,
    });
    for (let i = 0; i < 3; i++) record({ protocol: MACRO_PROTOCOL });
    assert.deepEqual(await recordedExpansions({ sysroot: "", log }, root, []), {
      files: {},
      unavailable:
        "the record of macro expansions is over its limit of 1 records",
    });
    const launches = [];
    const spawning = channel("child_process");
    const onSpawn = (e) => launches.push(e);
    spawning.subscribe(onSpawn);
    t.after(() => spawning.unsubscribe(onSpawn));
    assert.equal((await index()).toolchain.rust.cached, true);
    assert.deepEqual(rows(), used);
    assert.equal(launches.length, 0);
    const edit = "// changed offsets\n";
    write(file, edit + source);
    assert.equal((await query(true)).data, null);
    assert.equal((await query()).toolchain.rust.state, "stale");
    assert.equal(launches.length, 0);
    assert.equal(
      rows().some((l) => l.data?.toolchain),
      false,
    );
    assert.equal((await index()).toolchain.rust.state, "used");
    const current = rows();
    for (const old of shadows) {
      const updated = current.find((l) => l.id === old.id);
      assert.equal(updated.data.toolchain.origin, "toolchain");
      assert.equal(
        updated.data.localBinding.start,
        old.data.localBinding.start + edit.length,
      );
      assert.equal(
        updated.data.localBinding.end,
        old.data.localBinding.end + edit.length,
      );
    }
    write(file, source);
    settings(false);
    assert.equal((await query()).toolchain, undefined);
    assert.deepEqual(rows(), bare);
    // Two folders with a manifest each: one whose run was stopped for memory
    // says so, and the next index runs it again though nothing has changed.
    const folders = join(work, "folders");
    const crate = (name, code) => {
      mkdirSync(join(folders, name, "src"), { recursive: true });
      writeFileSync(
        join(folders, name, "Cargo.toml"),
        `${pkg(name)}[workspace]\n`,
      );
      writeFileSync(join(folders, name, "src", "lib.rs"), code);
    };
    const code = "pub fn a() {}\npub fn b() {\n    a();\n}\n";
    crate("one", code);
    crate("two", code);
    await initializeWorkspace(folders, undefined, { trust: "trusted" });
    // As a person runs it: the command makes its passes one after the other.
    const command = (args, leastFree = "0", cwd = folders) =>
      spawnSync(process.execPath, [cli, "graph", ...args], {
        cwd,
        encoding: "utf8",
        env: { ...process.env, PYMTHEG_TEST_LEAST_FREE: leastFree },
      }).stdout;
    const after = (args, leastFree, cwd) => {
      command(args, leastFree, cwd);
      const { rust } = JSON.parse(
        command(["status", "--json"], "0", cwd),
      ).toolchain;
      return [
        rust.state,
        (rust.roots ?? []).map(({ root, again }) => [root, again]),
        rust.gapNote,
      ];
    };
    const whole = ["used", [], undefined];
    assert.deepEqual(after(["index"]), whole);
    crate("two", `${code}// edited\n`);
    const short = after(["index"], `${2 ** 60}`);
    assert.deepEqual(short.slice(0, 2), ["used", [["two", true]]]);
    assert.match(short[2], /^1 folder has .* two: \S+ was stopped before this/);
    // A query after an edit elsewhere runs nothing, and the reason stays.
    writeFileSync(join(folders, "note.go"), "package note\n");
    assert.deepEqual(after(["search", "helper"]), short);
    assert.deepEqual(after(["index"]), whole);
    // Beside a workspace's packages, an edit of what no Rust code names leaves
    // the answers in place; one of a file that a build script names does not.
    const mixed = join(work, "mixed");
    const put = (path, text) => {
      mkdirSync(dirname(join(mixed, path)), { recursive: true });
      writeFileSync(join(mixed, path), text);
    };
    put("Cargo.toml", '[workspace]\nmembers = ["crates/a"]\n');
    put("crates/a/Cargo.toml", pkg("a"));
    put("crates/a/src/lib.rs", code);
    put(
      "crates/a/build.rs",
      'fn main() { println!("cargo:rerun-if-changed=../../web/schema.json"); }',
    );
    put("web/schema.json", "{}");
    await initializeWorkspace(mixed, undefined, { trust: "trusted" });
    assert.deepEqual(after(["index"], "0", mixed), whole);
    put("web/app.ts", "export const a = 1;\n");
    assert.deepEqual(after(["callers", "a"], "0", mixed), whole);
    put("web/schema.json", "{ }");
    assert.equal(after(["callers", "a"], "0", mixed)[0], "stale");
  },
);
