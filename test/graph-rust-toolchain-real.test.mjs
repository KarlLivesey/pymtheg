// SPDX-License-Identifier: MIT
import "./isolated-config.ts";
// C-43: the Rust toolchain route with the real rust-analyzer, when it and
// cargo are on PATH (skipped otherwise, and a no-op without rust-src).
import assert from "node:assert/strict";
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { describe, test as nodeTest } from "node:test";
import { fileURLToPath } from "node:url";
import {
  graphView,
  symbolReference,
} from "../dist/architecture/code-links-graph.js";
import { resolveOne } from "../dist/architecture/code-links-resolve.js";
import {
  couldReach,
  openLink,
  recordCode,
} from "../dist/architecture/plan-drift-open.js";
import { possibleCalls } from "../dist/graph/command-possible.js";
import { queryGraph } from "../dist/graph/command-queries.js";
import { heldCode } from "../dist/architecture/plan-code.js";
import {
  close,
  findSymbols,
  openSqliteGraphStore,
} from "../dist/graph/store.js";
import {
  index,
  ownCargoHome,
  sameRows,
  scratch,
  treeContents,
  writeProject,
} from "./rust-toolchain-harness.ts";

// One after the other: two indexes in one process share what the last one
// derived from Cargo, so each would sometimes read the other's.
const cases = [];
const test = (...args) => cases.push(args);

const FIXTURE = fileURLToPath(
  new URL("./fixtures/graph-rust-toolchain/basic", import.meta.url),
);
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
  async (t) => {
    const environment = await ownCargoHome(t);
    await scratch(async (root) => {
      const project = join(root, "basic");
      cpSync(FIXTURE, project, { recursive: true });
      // What the repository ships to steer the tools: a project file for
      // rust-analyzer, and a Cargo configuration that builds elsewhere and
      // names a folder its code reads.
      writeProject(project, {
        "rust-project.json": '{"crates": []}',
        ".rust-project.json": '{"crates": []}',
        ".cargo/config.toml": `[build]\nbuild-dir = ${JSON.stringify(join(root, "elsewhere"))}\n[env]\nSHARED = { value = "app/shared", relative = true }\n`,
        "app/shared/given.rs":
          "pub fn given() -> crate::shapes::Square { crate::shapes::Square::new(1.0) }\n",
        "app/src/configured.rs":
          'mod inner {\n    include!(concat!(env!("SHARED"), "/given.rs"));\n}\npub fn uses() {\n    inner::given().side();\n}\n#[cfg(not(has_generated))]\npub fn off() {\n    crate::util::helper();\n}\n',
        "app/src/lib.rs":
          readFileSync(join(project, "app/src/lib.rs"), "utf8") +
          '#[cfg(feature = "other")]\nmacro_rules! tell { ($($a:tt)*) => { eprintln!($($a)*) }; }\n#[cfg(not(feature = "other"))]\nmacro_rules! tell { ($($a:tt)*) => {}; }\npub fn left(_: &Left) {}\npub fn right(_: &Right) {}\n#[cfg(feature = "other")]\nmacro_rules! fix { ($e:expr) => { $crate::left(&$e) }; }\n#[cfg(not(feature = "other"))]\nmacro_rules! fix { ($e:expr) => { $crate::right(&$e) }; }\npub trait Wide {\n    fn wide(&self);\n}\nimpl Wide for u8 {\n    fn wide(&self) {}\n}\nimpl Wide for i32 {\n    fn wide(&self) {}\n}\npub fn narrow(_: &u8) {}\nmacro_rules! hush { ($e:expr) => {}; }\nmacro_rules! narrowed { ($e:expr) => { $crate::narrow(&$e) }; }\npub mod named {\n    #[cfg(feature = "other")]\n    pub(crate) use hush as say;\n    #[cfg(not(feature = "other"))]\n    pub(crate) use narrowed as say;\n}\nmod configured;\nmod made;\npub mod steps;\nmod reads;\n#[cfg(feature = "fast")]\nmod fast;\nmacro_rules! twice { ($n:ident) => { pub fn $n() {} }; }\n#[cfg(not(feature = "fast"))]\ntwice!(picked);\n#[cfg(feature = "fast")]\ntwice!(picked);\ntwice!(single);\n' +
          // One that changes what a name means to code that does not ask for it.
          '#[cfg(feature = "other")]\npub fn by_other() {}\n#[cfg(not(feature = "other"))]\npub fn by_other() {}\n' +
          // Asked for by one of two features, by a flag the build script
          // prints for `other`, and through a type that is another one then.
          '#[cfg(feature = "other")]\npub type Word = u8;\n#[cfg(not(feature = "other"))]\npub type Word = u16;\npub fn word() -> Word {\n    1\n}\n#[cfg(any(feature = "fast", feature = "other"))]\npub fn either() {\n    by_other();\n}\n#[derive(Default)]\npub struct Left;\nimpl Left {\n    pub fn value(&self) {}\n}\n#[derive(Default)]\npub struct Right;\nimpl Right {\n    pub fn value(&self) {}\n}\n#[cfg(feature = "other")]\npub fn sides() -> (Left, Option<Right>) {\n    todo!()\n}\n#[cfg(not(feature = "other"))]\npub fn sides() -> (Left, Option<Right>) {\n    todo!()\n}\n#[cfg(use_alt)]\npub fn flagged() {}\n#[cfg(not(use_alt))]\npub fn flagged() {}\npub struct One;\nimpl One {\n    pub fn value(&self) {}\n}\npub struct Two;\nimpl Two {\n    pub fn value(&self) {}\n}\n#[cfg(feature = "other")]\npub type Active = One;\n#[cfg(not(feature = "other"))]\npub type Active = Two;\n#[cfg(test)]\npub type Mode = One;\n#[cfg(not(test))]\npub type Mode = Two;\npub fn mode(x: &Mode) {\n    x.value();\n}\nmod kinds;\npub fn session() -> kinds::Context {\n    kinds::Context {}\n}\npub fn uses_session() {\n    session().value();\n}\npub fn handle() -> kinds::Handle {\n    kinds::Handle {}\n}\n#[cfg(all(feature = "other", not(feature = "third")))]\npub fn backend() {}\n#[cfg(any(not(feature = "other"), feature = "third"))]\npub fn backend() {}\npub fn plain(y: &Two) {\n    y.value();\n}\n' +
          // The same type by another name, and as a function pointer's argument.
          "pub mod facade {\n    pub use crate::kinds::Context as Session;\n}\npub fn opened() -> facade::Session {\n    kinds::Context {}\n}\npub fn invoke(f: fn(kinds::Context)) {\n    f(opened());\n}\npub fn uses_opened() {\n    opened().value();\n    invoke(|h| h.value());\n}\npub struct Held {\n    #[cfg(test)]\n    pub kind: One,\n    #[cfg(not(test))]\n    pub kind: Two,\n}\npub fn uses_held(held: &Held) {\n    held.kind.value();\n}\npub struct Client {\n    #[cfg(test)]\n    pub backend: Box<One>,\n    #[cfg(not(test))]\n    pub backend: Two,\n}\npub fn uses_client(client: &Client) {\n    client.backend.value();\n}\nmod common {\n    pub fn fetch() {}\n}\nmod mock {\n    pub fn fetch() {}\n}\nuse common::*;\n#[cfg(test)]\nuse mock::fetch;\npub fn load() {\n    fetch();\n}\npub trait Mock {\n    fn go(&self) {}\n}\npub trait Live {\n    fn go(&self) {}\n}\npub struct Env;\n#[cfg(test)]\nimpl Mock for Env {}\n#[cfg(not(test))]\nimpl Live for Env {}\npub fn uses_env() {\n    Env.go();\n}\n#[cfg(test)]\npub fn apply(_: fn(One)) {}\n#[cfg(not(test))]\npub fn apply(_: fn(Two)) {}\npub fn uses_apply() {\n    apply(|v| v.value());\n}\n#[cfg(bundled)]\npub fn bundled() {}\n#[cfg(not(bundled))]\npub fn bundled() {}\nmod chooser;\nmod fake;\npub fn read() {}\npub trait Encode {\n    fn encode(&self);\n}\nimpl Encode for u64 {\n    fn encode(&self) {}\n}\nimpl Encode for u8 {\n    fn encode(&self) {}\n}\npub struct Message {\n    #[cfg(test)]\n    pub data: Option<u64>,\n    #[cfg(not(test))]\n    pub data: Option<u8>,\n}\npub fn send() {\n    let n = 2u8;\n    n.encode();\n}\n#[cfg(native)]\npub fn native() {}\n#[cfg(not(native))]\npub fn native() {}\n" +
          // Traits that a conditional glob brings, for one type.
          'pub mod short {\n    pub trait Sized2 {\n        fn size(&self) {}\n    }\n    impl Sized2 for crate::Env {}\n}\npub mod long {\n    pub trait Sized4 {\n        fn size(&self) {}\n    }\n    impl Sized4 for crate::Env {}\n}\n#[cfg(feature = "fast")]\npub mod extended {\n    #[cfg(feature = "other")]\n    use crate::short::*;\n    #[cfg(not(feature = "other"))]\n    use crate::long::*;\n    pub fn sizes() {\n        crate::Env.size();\n    }\n}\n',
        // A type's name in another module, and a third feature that decides
        // between two versions of a function.
        "app/src/fake.rs": "pub fn read() {}\n",
        "app/src/chooser.rs":
          "#[cfg(test)]\nuse crate::fake;\n#[cfg(test)]\nuse fake::*;\n#[cfg(not(test))]\nuse super::*;\npub fn load() {\n    read();\n}\n",
        "app/src/kinds.rs":
          '#[cfg(feature = "other")]\npub type Handle = crate::One;\n#[cfg(not(feature = "other"))]\npub type Handle = crate::Two;\n#[cfg(test)]\npub type Context = crate::One;\n#[cfg(not(test))]\npub type Context = crate::Two;\n',
        "app/build.rs": readFileSync(
          join(project, "app/build.rs"),
          "utf8",
        ).replace(
          "fn main() {",
          'fn main() {\n    println!("cargo:rustc-check-cfg=cfg(use_alt)");\n    if env::var_os("CARGO_FEATURE_OTHER").is_some() {\n        println!("cargo:rustc-cfg=use_alt");\n    }\n    // In neither run: only `fast` without the others.\n    println!("cargo:rustc-check-cfg=cfg(native)");\n    if env::var_os("CARGO_FEATURE_FAST").is_some() && env::var_os("CARGO_FEATURE_OTHER").is_none() {\n        println!("cargo:rustc-cfg=native");\n    }\n    // In both runs, but not with `other` alone.\n    println!("cargo:rustc-check-cfg=cfg(bundled)");\n    if env::var_os("CARGO_FEATURE_OTHER").is_none() || env::var_os("CARGO_FEATURE_THIRD").is_some() {\n        println!("cargo:rustc-cfg=bundled");\n    }',
        ),
        "app/src/fast.rs": `fn told(left: Option<crate::Left>) {\n    tell!("{}", 1);\n    left.map(|two| two.value());\n}\nfn fixed() {\n    let three = Default::default();\n    fix!(three);\n    three.value();\n}\nfn renamed() {\n    use crate::Wide as _;\n    let four = 1;\n    crate::named::say!(four);\n    four.wide();\n}\nmod nested {\n    use crate::Wide as _;\n    macro_rules! print { ($s:tt, $e:expr) => { crate::narrow(&$e) }; }\n    #[cfg(feature = "other")]\n    macro_rules! show { ($($a:tt)*) => {}; }\n    #[cfg(not(feature = "other"))]\n    macro_rules! show { ($($a:tt)*) => {{ print!($($a)*); }}; }\n    fn shown() {\n        let five = 1;\n        show!("{}", five);\n        five.wide();\n    }\n}\nfn kept(left: Option<crate::Left>) {\n    left.map(|one| one.value());\n}\npub fn uses() {\n    crate::picked();\n    crate::single();\n    crate::by_other();\n    crate::flagged();\n}\nfn read(x: &crate::Active) {\n    x.value();\n    crate::handle().value();\n    crate::backend();\n    crate::native();\n    crate::bundled();\n    platform::held().value();\n    platform::choose();\n    use platform::Width as _;\n    platform::frame().2.width();\n    platform::sized().width();\n    platform::packet().data.width();\n    platform::Takes::takes(&platform::frame(), platform::held());\n}\nfn through(table: &platform::Table) {\n    use platform::Width as _;\n    table.keys().width();\n}\n// One each: what is in doubt in a function is so for all of it.\nfn turned() {\n    platform::turned().0.value();\n}\nfn counted() {\n    platform::counted().0.value();\n}\nfn left_out_0() {\n    platform::given().0.transport.value();\n}\nfn left_out_1() {\n    platform::plain().0.transport.value();\n}\nfn left_out_2() {\n    platform::bare().transport.value();\n}\nfn left_out_3() {\n    platform::alias().0.transport.value();\n}\nfn left_out_4() {\n    use platform::Shown as _;\n    platform::lent().0.shown();\n}\nfn left_out_5() {\n    platform::pooled().0.all[0].value();\n}\nfn left_out_6() {\n    platform::keyed().0.hasher().value();\n}\nfn alike_0() {\n    platform::tried().ok().unwrap().value();\n}\nfn alike_1() {\n    platform::sent().ok().unwrap().value();\n}\nfn alike_2() {\n    platform::hashed().into_iter().last().unwrap().value();\n}\nfn alike_3() {\n    platform::shared().unwrap().value();\n}\nfn literal() {\n    use platform::Width as _;\n    #[cfg(feature = "other")]\n    let v = 1u8;\n    #[cfg(not(feature = "other"))]\n    let v = 1u16;\n    v.width();\n}\nfn called() {\n    use platform::Width as _;\n    crate::word().width();\n    crate::word().leading_zeros();\n}\nfn patterned() {\n    use platform::Width as _;\n    #[cfg(feature = "other")]\n    let (p, _) = (1u8, 0);\n    #[cfg(not(feature = "other"))]\n    let p = 1u16;\n    p.width();\n    crate::single();\n}\nfn turning() {\n    <crate::steps::Turned>::default();\n}\nfn boxed() {\n    platform::client().backend.value();\n}\nfn unwritten(x: &crate::steps::Holder) {\n    x.inner.start().finish();\n}\n#[cfg(test)]\nfn tested() {\n    platform::on_windows();\n}\nmacro_rules! once { ($n:ident) => { pub fn $n() {} }; }\nonce!(flash);\n`,
        "app/Cargo.toml": `${readFileSync(join(project, "app/Cargo.toml"), "utf8")}platform = { package = "platform-core", path = "../platform" }\n\n[features]\nfast = []\nother = ["platform/alt"]\nthird = []\n\n[dev-dependencies]\nplatform = { package = "platform-core", path = "../platform", features = ["mock"] }\n\n[target.'cfg(not(target_family = "unix"))'.dev-dependencies]\nplatform = { package = "platform-core", path = "../platform", features = ["win"] }\n`,
        "Cargo.toml":
          '[workspace]\nmembers = ["app", "macros", "platform"]\nresolver = "2"\n',
        "Cargo.lock": readFileSync(join(project, "Cargo.lock"), "utf8").replace(
          ' "macros",\n]\n',
          ' "macros",\n "platform-core",\n]\n\n[[package]]\nname = "platform-core"\nversion = "0.1.0"\n',
        ),
        "platform/Cargo.toml":
          '[package]\nname = "platform-core"\nversion = "0.1.0"\nedition = "2021"\n\n[features]\nalt = []\nmock = []\nwin = []\n',
        "platform/src/lib.rs":
          'pub struct Link<T = Http> {\n    pub transport: T,\n}\npub struct Http;\nimpl Http {\n    pub fn value(&self) {}\n}\npub struct Mocked;\nimpl Mocked {\n    pub fn value(&self) {}\n}\n#[cfg(feature = "alt")]\npub type Given = (Link<Mocked>, u8);\n#[cfg(not(feature = "alt"))]\npub type Given = (Link, u8);\n#[cfg(feature = "alt")]\npub type Plain = (Link, u8);\n#[cfg(not(feature = "alt"))]\npub type Plain = (Link<Mocked>, u8);\n#[cfg(feature = "alt")]\npub type Bare = Link<Mocked>;\n#[cfg(not(feature = "alt"))]\npub type Bare = Link;\npub fn given() -> Given {\n    todo!()\n}\npub fn plain() -> Plain {\n    todo!()\n}\npub fn bare() -> Bare {\n    todo!()\n}\npub type Via<T = Http> = Link<T>;\n#[cfg(feature = "alt")]\npub type Alias = (Via<Mocked>, u8);\n#[cfg(not(feature = "alt"))]\npub type Alias = (Via, u8);\npub fn alias() -> Alias {\n    todo!()\n}\npub struct East;\nimpl East {\n    pub fn value(&self) {}\n}\npub struct West;\nimpl West {\n    pub fn value(&self) {}\n}\npub type Swapped<X, Y> = (Y, X);\n#[cfg(feature = "alt")]\npub type Turned = Swapped<East, West>;\n#[cfg(not(feature = "alt"))]\npub type Turned = (East, West);\npub fn turned() -> Turned {\n    todo!()\n}\npub struct North;\nimpl North {\n    pub fn value(&self) {}\n}\npub struct South;\nimpl South {\n    pub fn value(&self) {}\n}\npub type Counted<const N: usize, X, Y> = (Y, X, [u8; N]);\n#[cfg(feature = "alt")]\npub type Count = Counted<3, North, South>;\n#[cfg(not(feature = "alt"))]\npub type Count = (South, North, [u8; 3]);\npub fn counted() -> Count {\n    todo!()\n}\npub trait Shown {\n    fn shown(self);\n}\nimpl Shown for One {\n    fn shown(self) {}\n}\nimpl Shown for &One {\n    fn shown(self) {}\n}\n#[cfg(feature = "alt")]\npub type Lent = (&\'static One, u8);\n#[cfg(not(feature = "alt"))]\npub type Lent = (One, u8);\npub fn lent() -> Lent {\n    todo!()\n}\npub struct Pool<A, B = Vec<A>> {\n    pub one: A,\n    pub all: B,\n}\n#[cfg(feature = "alt")]\npub type Pooled = (Pool<One, Vec<Two>>, u8);\n#[cfg(not(feature = "alt"))]\npub type Pooled = (Pool<One>, u8);\npub fn pooled() -> Pooled {\n    todo!()\n}\n#[cfg(feature = "alt")]\npub type Keyed = (std::collections::HashMap<u8, u8, One>, u8);\n#[cfg(not(feature = "alt"))]\npub type Keyed = (std::collections::HashMap<u8, u8>, u8);\npub fn keyed() -> Keyed {\n    todo!()\n}\npub struct Same;\nimpl Same {\n    pub fn value(&self) {}\n}\n#[cfg(feature = "alt")]\npub type Tried = Result<Same, &\'static str>;\n#[cfg(not(feature = "alt"))]\npub type Tried = Result<Same, String>;\npub fn tried() -> Tried {\n    todo!()\n}\n#[cfg(feature = "alt")]\npub type Sent = Result<Same, Box<dyn std::error::Error + Send + Sync>>;\n#[cfg(not(feature = "alt"))]\npub type Sent = Result<Same, Box<dyn std::error::Error>>;\npub fn sent() -> Sent {\n    todo!()\n}\n#[cfg(feature = "alt")]\npub type Hashed = std::collections::HashSet<Same, Two>;\n#[cfg(not(feature = "alt"))]\npub type Hashed = std::collections::HashSet<Same>;\npub fn hashed() -> Hashed {\n    todo!()\n}\n#[cfg(feature = "alt")]\npub type Shared = Option<&\'static Same>;\n#[cfg(not(feature = "alt"))]\npub type Shared = Option<Same>;\npub fn shared() -> Shared {\n    todo!()\n}\npub struct One;\nimpl One {\n    pub fn value(&self) {}\n}\npub struct Two;\nimpl Two {\n    pub fn value(&self) {}\n}\n#[cfg(feature = "alt")]\npub type Handle = One;\n#[cfg(not(feature = "alt"))]\npub type Handle = Two;\n#[cfg(feature = "mock")]\npub fn choose() {}\n#[cfg(not(feature = "mock"))]\npub fn choose() {}\n#[cfg(feature = "win")]\npub fn on_windows() {}\n#[cfg(not(feature = "win"))]\npub fn on_windows() {}\npub fn held() -> Handle {\n    Handle {}\n}\npub struct Client {\n    #[cfg(feature = "alt")]\n    pub backend: Box<One>,\n    #[cfg(not(feature = "alt"))]\n    pub backend: Two,\n}\npub fn client() -> Client {\n    todo!()\n}\npub trait Width {\n    fn width(&self);\n}\nimpl Width for [u8; 2] {\n    fn width(&self) {}\n}\nimpl Width for [u8; 4] {\n    fn width(&self) {}\n}\n#[cfg(feature = "alt")]\npub const WIDTH: usize = 2;\n#[cfg(not(feature = "alt"))]\npub const WIDTH: usize = 4;\nimpl Width for u8 {\n    fn width(&self) {}\n}\nimpl Width for u16 {\n    fn width(&self) {}\n}\npub struct Frame(\n    #[cfg(not(feature = "alt"))] pub u64,\n    #[cfg(feature = "alt")] pub u32,\n    #[cfg(not(feature = "alt"))] pub u64,\n    #[cfg(feature = "alt")] pub u32,\n    #[cfg(not(feature = "alt"))] pub u16,\n    #[cfg(feature = "alt")] pub u8,\n);\npub fn frame() -> Frame {\n    Frame(0, 0, 0)\n}\npub fn sized() -> [u8; WIDTH] {\n    [0; WIDTH]\n}\npub const WIDE: usize = 2;\npub const NARROW: usize = 4;\nimpl Width for [u32; WIDE] {\n    fn width(&self) {}\n}\nimpl Width for [u16; NARROW] {\n    fn width(&self) {}\n}\n#[derive(Default)]\npub struct Packet {\n    #[cfg(feature = "alt")]\n    pub data: [u32; WIDE],\n    #[cfg(not(feature = "alt"))]\n    pub data: [u16; NARROW],\n}\npub fn packet() -> Packet {\n    Packet::default()\n}\npub trait Takes<T> {\n    fn takes(&self, _: T) {}\n}\nimpl Takes<One> for Frame {\n    fn takes(&self, _: One) {}\n}\nimpl Takes<Two> for Frame {\n    fn takes(&self, _: Two) {}\n}\n#[cfg(feature = "alt")]\npub type Table = std::collections::HashMap<u8, u8>;\n#[cfg(not(feature = "alt"))]\npub type Table = std::collections::BTreeMap<u8, u8>;\nimpl Width for std::collections::hash_map::Keys<\'_, u8, u8> {\n    fn width(&self) {}\n}\nimpl Width for std::collections::btree_map::Keys<\'_, u8, u8> {\n    fn width(&self) {}\n}\n',
        "app/src/steps.rs": [
          "pub struct Steps;",
          "impl Iterator for Steps {",
          "    type Item = u8;",
          "    fn next(&mut self) -> Option<u8> {",
          "        None",
          "    }",
          "}",
          // What has two versions, for a package that builds the other one.
          "pub struct Choice;",
          "impl Choice {",
          '    #[cfg(feature = "other")]',
          "    pub fn mode(&self) {}",
          '    #[cfg(not(feature = "other"))]',
          "    pub fn mode(&self) {}",
          "}",
          '#[cfg(feature = "other")]',
          "pub mod imp {",
          "    pub fn serve() {}",
          "}",
          '#[cfg(not(feature = "other"))]',
          "pub mod imp {",
          "    pub fn serve() {}",
          "}",
          // The type's own impl, where the source alone sees the trait's.
          "pub struct Gen<T>(T);",
          "impl<T> Iterator for Gen<T> {",
          "    type Item = u8;",
          "    fn next(&mut self) -> Option<u8> {",
          "        None",
          "    }",
          "}",
          // A derive's method, for a type only rust-analyzer tells; and a type
          // that is another by feature, which `fast.rs` asks for.
          "#[derive(Clone, PartialEq)]",
          "pub struct Kept<T>(T);",
          "pub fn keeps(all: &[Kept<u8>]) {",
          "    all.iter().map(|each| each.clone()).count();",
          "    all[0].eq(&all[1]);",
          "}",
          "#[cfg(test)]",
          "mod checks {",
          "    #[derive(Clone)]",
          "    struct Own<T>(T);",
          "    fn owns(all: &[Own<u8>]) {",
          "        all.iter().map(|own| own.clone()).count();",
          "    }",
          "}",
          '#[cfg(feature = "other")]',
          "#[derive(Default)]",
          "pub struct Turned(u8);",
          '#[cfg(not(feature = "other"))]',
          "#[derive(Default)]",
          "pub struct Turned;",
          // Methods no text has, of a type that is another by feature.
          "macro_rules! generate { ($t:ident, $r:ident) => { impl $t { pub fn start(&self) -> $r { $r } } impl $r { pub fn finish(self) {} } }; }",
          "pub struct Quick;",
          "pub struct QuickEnd;",
          "pub struct Slow;",
          "pub struct SlowEnd;",
          "generate!(Quick, QuickEnd);",
          "generate!(Slow, SlowEnd);",
          '#[cfg(feature = "other")]',
          "pub type Runner = Quick;",
          '#[cfg(not(feature = "other"))]',
          "pub type Runner = Slow;",
          "pub struct Holder {",
          "    pub inner: Runner,",
          "}",
          "pub fn drive(them: &mut Gen<u8>) {",
          "    them.next();",
          "}",
          "pub fn walk(steps: &mut dyn Iterator<Item = u8>) {",
          "    Some(1).map(|_| steps.next());",
          "}",
          // A trait a macro makes, and an impl one makes.
          "macro_rules! declare { ($t:ident, $m:ident) => { pub trait $t { fn $m(&self); } }; }",
          "macro_rules! acts { ($m:ident) => { impl Act for Made { fn $m(&self) {} } }; }",
          "declare!(Act, act);",
          "pub struct Made;",
          "acts!(act);",
          "impl Act for Steps {",
          "    fn act(&self) {}",
          "}",
          "pub fn run(x: &dyn Act) {",
          "    x.act();",
          "}",
          // Two library traits of one name.
          "impl std::fmt::Write for Steps {",
          "    fn write_str(&mut self, _: &str) -> std::fmt::Result {",
          "        Ok(())",
          "    }",
          "    fn write_fmt(&mut self, _: std::fmt::Arguments<'_>) -> std::fmt::Result {",
          "        Ok(())",
          "    }",
          "}",
          "pub fn io(w: &mut dyn std::io::Write) {",
          '    w.write_fmt(format_args!("a")).ok();',
          "}",
          "pub fn text(out: &mut dyn std::fmt::Write) {",
          '    out.write_fmt(format_args!("a")).ok();',
          "}",
          "mod named {",
          "    pub trait Alias<T> {",
          "        fn assembled(t: T) -> Self;",
          "    }",
          "}",
          "use named::Alias as Other;",
          "impl Other<u8> for Steps {",
          "    fn assembled(_: u8) -> Self {",
          "        Steps",
          "    }",
          "}",
          "pub fn assemble<T: Other<u8>>() -> T {",
          "    T::assembled(3)",
          "}",
          "",
        ].join("\n"),
        // Items a macro makes of names written in its call.
        "app/src/made.rs": [
          "macro_rules! handler { ($name:ident, $kind:ident) => { pub fn $name() {} pub struct $kind; }; }",
          "macro_rules! methods { ($($name:ident)*) => { $(pub fn $name(&self) {})* }; }",
          "macro_rules! flags { ($name:ident $($flag:ident)*) => { pub struct $name; impl $name { $(pub const $flag: u8 = 1;)* } }; }",
          "macro_rules! hidden { ($($name:ident)*) => { pub mod helper { $(pub const $name: u8 = 1;)* } }; }",
          "macro_rules! dropped { ($name:ident) => {}; }",
          "handler!(get, Get /* ) } */);",
          "dropped!(never);",
          "hidden!(INSIDE);",
          "pub struct Router;",
          "impl Router {",
          "    methods!(post);",
          "}",
          "mod inner {",
          "    flags!(Flags ON);",
          "}",
          "pub fn uses(r: Router) -> (Get, u8) {",
          "    get();",
          "    r.post();",
          "    dropped!(uses);",
          "    handler!(local, Local);",
          "    local();",
          "    (Get, inner::Flags::ON)",
          "}",
          "",
        ].join("\n"),
      });
      // Packages that the workspace does not count as its own, without a lock.
      // One names the workspace's crate by its path, with another feature on;
      // one names others of the same name and version, outside and inside.
      const nestedPackage = (folder, dependencies, code) => ({
        [`${folder}/Cargo.toml`]: `[package]\nname = "samples"\nversion = "0.1.0"\nedition = "2021"\n\n[workspace]\n\n[dependencies]\n${dependencies}\n`,
        [`${folder}/src/main.rs`]: `mod shared;\nfn inner() {}\nfn main() {\n${code}${"    inner();\n".repeat(200)}}\n`,
      });
      const stranger = (folder, name, code) => ({
        [`${folder}/Cargo.toml`]: `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n\n[workspace]\n`,
        [`${folder}/src/lib.rs`]: code,
      });
      writeProject(project, {
        ...nestedPackage(
          "app/samples",
          'own = { package = "app", path = "..", features = ["other"] }',
          "    let made = own::word();\n    Some(made).unwrap();\n    own::util::helper();\n    own::by_other();\n    own::flagged();\n    let choice = own::steps::Choice;\n    choice.mode();\n    own::steps::imp::serve();\n    own::made::get();\n    shared::both();\n",
        ),
        ...nestedPackage(
          "app/strangers",
          'core = { package = "platform-core", path = "../../../beside" }\nown = { package = "app", path = "../../third" }',
          "    core::held();\n    own::util::helper();\n",
        ),
        // Read by the workspace's own run too, whose answers it has.
        "app/samples/src/shared.rs":
          "fn one() {}\npub fn both() {\n    one();\n}\n",
        "app/src/reads.rs":
          '#[path = "../samples/src/shared.rs"]\npub mod shared;\n',
        ...stranger("../beside", "platform-core", "pub fn held() {}\n"),
        ...stranger(
          "third",
          "app",
          "pub mod util {\n    pub fn helper() {}\n}\n",
        ),
      });
      const before = treeContents(project);
      const dump = await index(project, root, {
        environment,
        store: "basic.sqlite",
      });
      if (
        dump.state.state === "unavailable" &&
        /rust-src/.test(dump.state.reason)
      )
        return; // no rust-src: nothing to check
      assert.equal(dump.state.state, "used", JSON.stringify(dump.state));
      assert.deepEqual(treeContents(project), before);
      assert.equal(existsSync(join(root, "elsewhere")), false);
      assert.equal(dump.state.disagreements, 0);
      // What a second run would need is kept with the first one's index.
      const { peakBytes, ...others } = dump.state.secondRun;
      assert.deepEqual(others, {});
      if (process.platform !== "win32") assert.ok(peakBytes > 5e7);
      // Their runs wait for the background's, and are then kept: the root's
      // own symbols, the library's and an answer of their own.
      assert.deepEqual(
        dump.state.nested.waiting.map(({ dir }) => dir),
        ["app/samples", "app/strangers"],
      );
      const nested = { environment, store: "nested.sqlite" };
      const link = (of, name, file) =>
        of.links.find(
          (l) =>
            l.targetName === name &&
            l.kind === "calls" &&
            l.file.startsWith(file),
        );
      const sample = (of) =>
        [
          "own::util::helper",
          "Some(made).unwrap",
          "inner",
          "own::by_other",
          "choice.mode",
          "own::steps::imp::serve",
          // By a flag that the build script sets there.
          "own::flagged",
          // Written by a macro.
          "own::made::get",
        ].map((name) => {
          const { targetSymbol: to, libraries } = link(of, name, "app/samples");
          return to
            ? [to.file, ...to.data.conditions]
            : (libraries?.[0]?.symbol ?? null);
        });
      const other = 'feature="other"';
      const leads = [
        ["app/src/util.rs"],
        "option::Option::unwrap",
        ["app/samples/src/main.rs"],
        ["app/src/lib.rs", other],
        ["app/src/steps.rs", other],
        ["app/src/steps.rs", other],
        ["app/src/lib.rs", "use_alt"],
        ["app/src/made.rs"],
      ];
      const ran = await index(project, root, { ...nested, rustNested: true });
      const { answered, waiting, failed } = ran.state.nested;
      assert.deepEqual([answered, waiting, failed], [2, [], []]);
      assert.deepEqual(sample(ran), leads);
      assert.match(
        link(ran, "own::by_other", "app/samples").data.toolchain.configuration,
        /as app\/samples is built \(app with .*\+feature="other"/,
      );
      const { configuration } = link(ran, "one", "app/samples").data.toolchain;
      assert.doesNotMatch(configuration, /is built/);
      // Crates of the same name and version that are not the root's.
      assert.deepEqual(
        ["core::held", "own::util::helper"].map(
          (name) => link(ran, name, "app/strangers").targetSymbol?.file,
        ),
        [undefined, "third/src/lib.rs"],
      );
      assert.deepEqual(treeContents(project), before);
      const kept = await index(project, root, nested);
      assert.deepEqual([kept.state.nested.answered, sample(kept)], [2, leads]);
      // With every feature on, a file reads the other of two calls of one
      // name than the one that is kept: no answer, not the kept one.
      const every = await index(project, root, {
        environment,
        store: "every.sqlite",
        rustAllFeatures: true,
      });
      assert.deepEqual(
        every.links
          .filter((l) => l.file === "app/src/fast.rs" && l.kind === "calls")
          .sort((a, b) => a.range.start - b.range.start)
          .map((l) => [l.targetName, l.targetSymbol?.identity])
          .sort(),
        [
          ["Default::default", undefined],
          // Another version where only `fast` is on.
          ["crate::backend", undefined],
          ["crate::bundled", undefined],
          ["crate::by_other", undefined],
          ["crate::flagged", undefined],
          ["crate::handle().value", undefined],
          ["crate::handle", "handle"],
          ["crate::native", undefined],
          ["crate::picked", undefined],
          ["crate::single", "single"],
          // A path that is the same in every build, in a function that is not.
          ["crate::single", "single"],
          // By a name of the type that is another by build.
          ["crate::word().leading_zeros", undefined],
          ["crate::word().width", undefined],
          ["crate::word", "word"],
          ["crate::word", "word"],
          ["<crate::steps::Turned>::default", undefined],
          ["left.map", undefined],
          ["left.map", undefined],
          // Two versions of a type that both hold it beside another.
          ["one.value", "impl Left::value"],
          ["p.width", undefined],
          // Which impl it is follows from an argument.
          ["platform::Takes::takes", undefined],
          // Through a dependency by the name `app` gives it.
          // The tests are built with another feature of it than the program.
          ["platform::choose", undefined],
          // A type that another build has in a box.
          // A parameter left out in one build is its default there.
          ["platform::alias().0.transport.value", undefined],
          ["platform::alias", "alias"],
          ["platform::bare().transport.value", undefined],
          ["platform::bare", "bare"],
          ["platform::client().backend.value", undefined],
          ["platform::client", "client"],
          // A field of a tuple, and an array, that is another by build.
          ["platform::frame().2.width", undefined],
          ["platform::frame", "frame"],
          ["platform::frame", "frame"],
          ["platform::given().0.transport.value", undefined],
          ["platform::given", "given"],
          ["platform::held().value", undefined],
          ["platform::held", "held"],
          ["platform::held", "held"],
          // One of a type outside the project, whose defaults are not read.
          ["platform::keyed().0.hasher().value", undefined],
          ["platform::keyed().0.hasher", undefined],
          ["platform::keyed", "keyed"],
          // A value in one build is a reference in the other.
          ["platform::lent().0.shown", undefined],
          ["platform::lent", "lent"],
          // Asked for on another platform only.
          ["platform::on_windows", undefined],
          ["platform::packet().data.width", undefined],
          ["platform::packet", "packet"],
          ["platform::plain().0.transport.value", undefined],
          ["platform::plain", "plain"],
          // An alias that uses its parameters in another order.
          ["platform::turned().0.value", undefined],
          ["platform::turned", "turned"],
          // The same type, written once after a constant.
          ["platform::counted().0.value", "impl South::value"],
          ["platform::counted", "counted"],
          // A default that names another parameter.
          ["platform::pooled().0.all[0].value", undefined],
          ["platform::pooled", "pooled"],
          ["platform::sized().width", undefined],
          ["platform::sized", "sized"],
          // What a library makes of a type that is another by build.
          ["table.keys().width", undefined],
          ["table.keys", undefined],
          ["three.value", undefined],
          // A macro's name that is another macro's by build, and a standard
          // one's that is the project's own.
          ["four.wide", undefined],
          ["five.wide", undefined],
          // After a macro of which no version leaves anything, unlike `fix`,
          // whose argument has another type in each.
          ["two.value", "impl Left::value"],
          // What is the same in both is an answer, whatever stands beside it.
          ["platform::tried().ok().unwrap().value", "impl Same::value"],
          ["platform::sent().ok().unwrap().value", "impl Same::value"],
          [
            "platform::hashed().into_iter().last().unwrap().value",
            "impl Same::value",
          ],
          ["platform::shared().unwrap().value", "impl Same::value"],
          ...["tried", "sent"].flatMap((name) => [
            [`platform::${name}().ok().unwrap`, undefined],
            [`platform::${name}().ok`, undefined],
          ]),
          ["platform::hashed().into_iter().last().unwrap", undefined],
          ["platform::hashed().into_iter().last", undefined],
          ["platform::hashed().into_iter", undefined],
          ["platform::shared().unwrap", undefined],
          ...["tried", "sent", "hashed", "shared"].map((name) => [
            `platform::${name}`,
            name,
          ]),
          // What a method no text has gives is another by build.
          ["x.inner.start", undefined],
          ["x.inner.start().finish", undefined],
          // A `let` with a literal, written once per build.
          ["v.width", undefined],
          ["x.value", undefined],
        ].sort(),
      );
      const calls = (of, name) =>
        of.links
          .filter(
            (l) =>
              l.file === "app/src/lib.rs" &&
              l.kind === "calls" &&
              l.targetName === name,
          )
          .sort((a, b) => a.range.start - b.range.start)
          .map((l) => l.targetSymbol?.identity);
      assert.deepEqual(calls(every, "by_other"), [undefined]);
      assert.deepEqual(calls(every, "crate::Env.size"), [undefined]);
      assert.deepEqual(calls(dump, "x.value"), [undefined]);
      assert.deepEqual(calls(dump, "session().value"), [undefined]);
      assert.deepEqual(calls(dump, "opened().value"), [undefined]);
      assert.deepEqual(calls(dump, "h.value"), [undefined]);
      assert.deepEqual(calls(dump, "held.kind.value"), [undefined]);
      assert.deepEqual(calls(dump, "client.backend.value"), [undefined]);
      // A type of the language is not that field's in code without a feature.
      assert.deepEqual(calls(dump, "n.encode"), ["impl Encode for u8::encode"]);
      assert.equal(
        dump.links.find((l) => l.targetName === "them.next").targetSymbol
          ?.identity,
        "impl<T> Iterator for Gen<T>::next",
      );
      const derived = (of, name) => {
        const link = of.links.find((l) => l.targetName === name);
        const { derivedFor } = link.data.toolchainLibrary ?? {};
        return [link.libraries?.[0]?.symbol, derivedFor];
      };
      const clone = "clone::Clone::clone";
      assert.deepEqual(derived(dump, "each.clone"), [clone, "Kept"]);
      const [equal] = derived(dump, "all[0].eq");
      assert.equal(equal, "cmp::PartialEq::eq");
      // Also as a file is parsed, before it is stored.
      assert.deepEqual(derived(dump, "own.clone"), [clone, "checks::Own"]);
      assert.deepEqual(derived(every, "<crate::steps::Turned>::default"), [
        undefined,
        undefined,
      ]);
      assert.deepEqual(calls(dump, "fetch"), [undefined]);
      assert.deepEqual(
        dump.links
          .filter((l) => l.file === "app/src/chooser.rs" && l.kind === "calls")
          .map((l) => l.targetSymbol?.identity),
        [undefined],
      );
      assert.deepEqual(calls(dump, "Env.go"), [undefined]);
      assert.deepEqual(calls(dump, "v.value"), [undefined]);
      // No answer of the default build's code goes, and none is replaced.
      const answers = (of) =>
        of.links
          .filter((l) => {
            const from = l.data?.toolchain?.configuration ?? "";
            return (
              from.includes("default features,") &&
              !/switches this/.test(from) &&
              // Its answers are kept only now.
              !/^app\/s(?:amples|trangers)\//.test(l.file)
            );
          })
          .map((l) => [
            l.file,
            l.range.start,
            l.kind,
            l.targetSymbol?.identity,
          ]);
      assert.deepEqual(answers(every), answers(dump));
      // A requirement on an item a macro makes in such code is waiting, not
      // missing, until the second run has answered.
      const read = (file, use) => {
        const store = openSqliteGraphStore(join(root, file), "tc");
        try {
          return use(store, graphView(store, []));
        } finally {
          close(store);
        }
      };
      const flash = read("every.sqlite", (store, view) => {
        const [symbol] = findSymbols(store, { name: "flash" });
        return {
          symbol: symbolReference(view, symbol),
          fingerprint: view.fingerprint(symbol),
          twins: [],
        };
      });
      assert.deepEqual(
        ["every.sqlite", "basic.sqlite"].map((file) =>
          read(file, (_, view) => resolveOne(flash, view, [], true).state),
        ),
        ["ok", "unverifiable"],
      );
      // The shipped environment is the code's own; what the build script's
      // cfg switches off has no answer.
      const configured = (name) => {
        const l = dump.links.find(
          (x) => x.file === "app/src/configured.rs" && x.targetName === name,
        );
        return [l?.targetSymbol?.identity, l?.data?.toolchain?.origin];
      };
      assert.deepEqual(configured("inner::given().side"), [
        "impl Square::side",
        "toolchain",
      ]);
      assert.deepEqual(configured("crate::util::helper"), [
        "helper",
        undefined,
      ]);
      assert.ok(
        dump.links.some((l) => l.data?.toolchain?.from === "unresolved"),
      );
      // Each of them is one symbol where its name is written, and links name
      // it; a name the macro drops, or puts in a place of its own, is none.
      const made = dump.links.filter((l) => l.file === "app/src/made.rs");
      const symbol = (l) => [l.targetSymbol?.kind, l.targetSymbol?.identity];
      assert.deepEqual(
        made
          .filter((l) => l.kind === "contains" && l.data.macroCall)
          .map((l) => [...symbol(l), l.range.end - l.range.start])
          .sort((a, b) => (a[1] < b[1] ? -1 : 1)),
        [
          ["struct", "Get", 3],
          ["function", "get", 3],
          ["method", "impl Router::post", 4],
          ["struct", "inner::Flags", 5],
          ["const", "inner::impl Flags::ON", 2],
        ],
      );
      for (const [name, ...want] of [
        ["get", "function", "get"],
        ["Get", "struct", "Get"],
        ["r.post", "method", "impl Router::post"],
        ["inner::Flags::ON", "const", "inner::impl Flags::ON"],
        ["local", undefined, undefined],
      ])
        for (const l of made.filter((x) => x.targetName === name))
          if (l.kind !== "contains") assert.deepEqual(symbol(l), want, name);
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
      // A derive path is resolved before expansion, so the module's
      // include! cannot shadow it (E0659): decided with no selection.
      const derive = dump.links.find(
        (l) => l.file === "app/src/lib.rs" && l.targetName === "macros::Hello",
      );
      assert.equal(derive?.targetSymbol?.identity, "derive_hello");
      assert.equal(derive.data.toolchain.selection, "none-seen");
      // A call on a trait object names the trait's method, and says so. To the
      // impls' methods it is a possible call, of a library trait's too.
      const dispatch = dump.links.find(
        (l) => l.file === "app/src/lib.rs" && l.targetName === "s.area",
      );
      assert.equal(dispatch.targetSymbol?.identity, "Shape::area");
      assert.equal(dispatch.data.toolchain.dispatch, "trait-method");
      const own = dump.links.find(
        (l) => l.file === "app/src/lib.rs" && l.targetName === "c.area",
      );
      assert.equal(own.targetSymbol?.identity, "impl Shape for Circle::area");
      assert.equal(own.data.toolchain.dispatch, undefined);
      const store = openSqliteGraphStore(join(root, "basic.sqlite"), "tc");
      try {
        const possible = (identity) => {
          const symbol = findSymbols(store).find(
            (one) => one.identity === identity,
          );
          assert.ok(symbol, identity);
          return possibleCalls(store, symbol, 10).map((call) => [
            call.matchKind,
            call.link.targetName,
          ]);
        };
        assert.deepEqual(possible("impl Shape for Circle::area"), [
          ["interface-method", "s.area"],
        ]);
        for (const [identity, ...calls] of [
          ["impl Iterator for Steps::next", ["interface-method", "steps.next"]],
          ["impl Act for Steps::act", ["interface-method", "x.act"]],
          // Its impl is no symbol: only the trait's name is known.
          ["impl Act for Made::act", ["name-only", "x.act"]],
          [
            "impl std::fmt::Write for Steps::write_fmt",
            ["interface-method", "out.write_fmt"],
          ],
        ])
          assert.deepEqual(possible(identity), calls, identity);
        // Followed because it is possible, a call is not counted as definite.
        const made = "impl Other<u8> for Steps::assembled";
        const { data: impact } = queryGraph(
          store,
          "impact",
          [made],
          5,
          100,
          false,
          true,
        );
        assert.deepEqual(impact.classCounts, { definite: 0, unresolved: 1 });
        assert.deepEqual(impact.links, []);
        assert.deepEqual(
          impact.possibleTraversalLinks.map((l) => l.certainty),
          ["unresolved"],
        );
        const path = queryGraph(store, "path", ["assemble", made], 5, 100).data;
        assert.deepEqual(path.classCounts, { definite: 0, unresolved: 1 });
        assert.deepEqual(
          path.possiblePath.links.map((l) => l.certainty),
          ["unresolved"],
        );
      } finally {
        close(store);
      }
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

const SEL_CRATE = {
  "Cargo.toml":
    '[package]\nname = "sel"\nversion = "0.1.0"\nedition = "2021"\n\n[features]\ndefault = ["fast"]\nfast = []\nextra = []\nmock = []\n[[bin]]\nname = "needs"\nrequired-features = ["extra"]\n[workspace]\nmembers = ["broken", "waits", "announces", "mentions", "host", "shared", "double"]\nresolver = "2"\n',
  // Built without its feature, the program is not the one Cargo runs.
  "src/bin/needs.rs": "fn main() {\n    sel::make();\n}\n",
  // One crate, built with another feature for the build script.
  "host/Cargo.toml":
    '[package]\nname = "host"\nversion = "0.1.0"\nedition = "2021"\n[dependencies]\nshared = { path = "../shared" }\ndouble = { path = "../double" }\nouter = "0.1"\n[build-dependencies]\nshared = { path = "../shared", features = ["scripts"] }\n[dev-dependencies]\ndouble = { path = "../double", features = ["mock"] }\n[[test]]\nname = "beside"\npath = "src/sub/check.rs"\n',
  // Another feature for the tests than for the program.
  "double/Cargo.toml":
    '[package]\nname = "double"\nversion = "0.1.0"\nedition = "2021"\n[features]\nmock = []\n',
  "double/src/lib.rs":
    '#[cfg(feature = "mock")]\npub fn serve() {}\n#[cfg(not(feature = "mock"))]\npub fn serve() {}\nmacro_rules! mocked { ($i:item) => { #[cfg(feature = "mock")] $i }; }\nmacro_rules! plain { ($i:item) => { #[cfg(not(feature = "mock"))] $i }; }\nmocked! { pub fn made() {} }\nplain! { pub fn made() {} }\nmacro_rules! same { ($i:item) => { $i }; }\nsame! { pub struct Part { #[cfg(feature = "mock")] pub mock: u8 } }\nmacro_rules! testing { ($i:item) => { #[cfg(test)] $i }; }\nmacro_rules! nested { ($n:ident) => { testing! { pub fn $n() {} } }; }\nnested!(within);\n#[cfg(not(test))]\nsame! { pub fn within() {} }\nmacro_rules! stand_in { ($n:ident) => { #[cfg(test)] pub fn $n() {} }; }\nmacro_rules! production { () => { pub fn clock() {} }; }\nstand_in!(clock);\n#[cfg(not(test))]\nproduction!();\nstand_in!(tick);\n#[cfg(not(test))]\npub use platform::*;\npub mod platform {\n    pub use super::actual as tick;\n}\npub fn actual() {}\n',
  // A build script that prints a cfg for one of the two builds only.
  "shared/build.rs":
    'fn main() {\n    println!("cargo:rustc-check-cfg=cfg(scripted)");\n    if std::env::var_os("CARGO_FEATURE_SCRIPTS").is_some() {\n        println!("cargo:rustc-cfg=scripted");\n    }\n}\n',
  "host/build.rs": "fn main() {\n    shared::pick();\n}\n",
  "host/src/lib.rs":
    "outer::for_tests! { pub fn foreign() {} }\n#[cfg(not(test))]\nouter::as_is! { pub fn foreign() {} }\nouter::as_is! { pub fn alone() {} }\npub mod sub;\npub fn run() {\n    shared::pick();\n    shared::plain();\n    shared::printed();\n    double::serve();\n    double::made();\n    core::mem::size_of::<double::Part>();\n    double::within();\n    double::clock();\n    double::tick();\n    foreign();\n    alone();\n    outer::shared::plain();\n}\n#[cfg(test)]\nmod tests {\n    fn uses() {\n        double::serve();\n    }\n}\n",
  // A test beside the program's own module.
  "host/src/sub/mod.rs": "pub fn uses() {\n    double::serve();\n}\n",
  "host/src/sub/check.rs": "fn uses() {}\n",
  "host/tests/whole.rs": "fn uses() {\n    double::serve();\n}\n",
  "shared/Cargo.toml":
    '[package]\nname = "shared"\nversion = "0.1.0"\nedition = "2021"\n[features]\nscripts = []\nown = []\n',
  "shared/src/lib.rs":
    '#[cfg(feature = "scripts")]\npub fn pick() {}\n#[cfg(not(feature = "scripts"))]\npub fn pick() {}\n#[cfg(not(feature = "own"))]\npub fn plain() {}\n#[cfg(scripted)]\npub fn printed() {}\n#[cfg(not(scripted))]\npub fn printed() {}\nmod first {\n    pub struct Kind;\n    impl Kind {\n        pub fn kind(&self) {}\n    }\n}\nmod second {\n    pub struct Kind;\n    impl Kind {\n        pub fn kind(&self) {}\n    }\n}\nmacro_rules! as_given { ($($i:item)*) => { $($i)* }; }\nas_given! {\n    #[cfg(not(feature = "scripts"))]\n    use first::Kind;\n}\nuse second::*;\npub fn kinds(x: &Kind) {\n    x.kind();\n}\n',
  // A build script that fails: only its own package goes without answers.
  "broken/Cargo.toml":
    '[package]\nname = "broken"\nversion = "0.1.0"\nedition = "2021"\nlinks = "broken"\n',
  // Its own script needs what that one prints, so it never starts.
  "waits/Cargo.toml":
    '[package]\nname = "waits"\nversion = "0.1.0"\nedition = "2021"\n[dependencies]\nbroken = { path = "../broken" }\n',
  // Two that need a variable of the user's: one says so to Cargo, one only
  // as it fails.
  "announces/Cargo.toml":
    '[package]\nname = "announces"\nversion = "0.1.0"\nedition = "2021"\n',
  "announces/build.rs":
    'fn main() {\n    println!("cargo:rerun-if-env-changed=MOON_HOME");\n    println!("cargo:rerun-if-env-changed=MOON_KEY");\n    if let Ok(key) = std::env::var("MOON_KEY") {\n        println!("cargo:rustc-cfg=key=\\"{key}\\"");\n        println!("cargo:rustc-env=MOON_KEY={key}");\n        println!("cargo:rerun-if-changed=/far/{key}");\n    }\n    assert!(std::env::var_os("MOON_HOME").is_some());\n}\n',
  "announces/src/lib.rs": "pub fn announces() {}\n",
  "mentions/Cargo.toml":
    '[package]\nname = "mentions"\nversion = "0.1.0"\nedition = "2021"\n',
  "mentions/build.rs":
    'fn main() {\n    std::env::var_os("MOON_PATH").expect("no moon; try setting `MOON_PATH`");\n}\n',
  "mentions/src/lib.rs": "pub fn mentions() {}\n",
  "waits/build.rs": "fn main() {}\n",
  "waits/src/lib.rs": "pub fn waits() {}\n",
  "broken/build.rs":
    'fn main() {\n    println!("cargo:rerun-if-changed=build.rs");\n    eprintln!("The moon\\u{7} is missing in {}.", std::env::var("CARGO_MANIFEST_DIR").unwrap());\n    panic!("no moon in {}, see RUSTC_WRAPPER", std::env::var("MOON_HOME").unwrap_or_default());\n}\n',
  "broken/src/lib.rs":
    "pub fn one() {}\npub fn two() { Iterator::for_each([1].iter(), |_| one()); }\n",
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
    "// One version per state of a feature a program needs",
    '#[cfg(feature = "extra")]',
    "pub fn make() {}",
    '#[cfg(not(feature = "extra"))]',
    "pub fn make() {}",
    "// A stand-in for tests",
    '#[cfg(any(test, feature = "mock"))]',
    "pub fn service() {}",
    '#[cfg(not(any(test, feature = "mock")))]',
    "pub fn service() {}",
    "#[cfg(not(test))]",
    "pub fn run() {",
    "    service();",
    "}",
    "pub fn always() {",
    "    service();",
    "}",
    "#[cfg(test)]",
    "fn tested() {",
    "    service();",
    "}",
    "",
  ].join("\n"),
  "src/mdb.rs":
    "pub struct MockDb;\n\nimpl MockDb {\n    pub fn get_db() -> u32 {\n        1\n    }\n}\n",
  "src/rdb.rs":
    "pub struct RealDb;\n\nimpl RealDb {\n    pub fn get_db() -> u32 {\n        2\n    }\n}\n",
  "src/extra.rs": "pub fn extra() -> u32 {\n    crate::plain()\n}\n",
};

/**
 * No manifest at the root: `a` has its own `shared` beside the registry's
 * and a lockfile; `b` has the registry's, and a setting that keeps its run
 * from our project file, so that rust-analyzer names both alike.
 */
const ROOTS = {
  "a/Cargo.toml":
    '[package]\nname = "a"\nversion = "0.1.0"\nedition = "2021"\n[workspace]\nmembers = ["shared"]\n[dependencies]\nshared = { path = "shared" }\n[dev-dependencies]\nouter = "0.1"\n',
  "a/Cargo.lock":
    'version = 4\n\n[[package]]\nname = "a"\nversion = "0.1.0"\ndependencies = [\n "outer",\n "shared 0.1.0",\n]\n\n[[package]]\nname = "outer"\nversion = "0.1.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\ndependencies = [\n "shared 0.1.0 (registry+https://github.com/rust-lang/crates.io-index)",\n]\n\n[[package]]\nname = "shared"\nversion = "0.1.0"\n\n[[package]]\nname = "shared"\nversion = "0.1.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n',
  "a/src/lib.rs":
    "pub fn run() {\n    shared::plain();\n}\n#[cfg(test)]\nmod tests {\n    fn uses() {\n        outer::shared::plain();\n    }\n}\n",
  "a/shared/Cargo.toml":
    '[package]\nname = "shared"\nversion = "0.1.0"\nedition = "2021"\n',
  "a/shared/src/lib.rs": "pub fn plain() {}\n",
  "b/Cargo.toml":
    '[package]\nname = "b"\nversion = "0.1.0"\nedition = "2021"\n[dependencies]\nshared = "0.1"\n',
  "b/src/lib.rs": "pub fn run() {\n    shared::plain();\n}\n",
};

/**
 * Registry packages: one that brings a copy of the project's own `shared`,
 * with the same name and version and another feature.
 */
const REGISTRY = {
  "outer/Cargo.toml":
    '[package]\nname = "outer"\nversion = "0.1.0"\nedition = "2021"\n[dependencies]\nshared = { version = "0.1", features = ["own"] }\n',
  "outer/src/lib.rs":
    "pub use shared;\n#[macro_export]\nmacro_rules! for_tests { ($i:item) => { #[cfg(test)] $i }; }\n#[macro_export]\nmacro_rules! as_is { ($i:item) => { $i }; }\n",
  "outer/.cargo-checksum.json": '{"files":{}}',
  "shared/Cargo.toml":
    '[package]\nname = "shared"\nversion = "0.1.0"\nedition = "2021"\n[features]\nown = []\n',
  "shared/src/lib.rs": "pub fn plain() {}\n",
  "shared/.cargo-checksum.json": '{"files":{}}',
};

test(
  "real rust-analyzer: a cfg-selected name is decided for the active configuration and labelled seen; a warm re-index stores the cold index's rows",
  needsAnalyzer,
  async (t) => {
    // The last would have Cargo run a program that is not there.
    const environment = {
      ...(await ownCargoHome(t)),
      MOON_HOME: "/far/moon",
      MOON_PATH: "/far/moon/bin",
      MOON_KEY: "tellNobody",
      RUSTC_WRAPPER: "/far/wrapper",
    };
    await scratch(async (root) => {
      const project = join(root, "sel");
      writeProject(join(root, "registry"), REGISTRY);
      const source = `[source.crates-io]\nreplace-with = "local"\n[source.local]\ndirectory = ${JSON.stringify(join(root, "registry"))}\n`;
      // A method by a name that more types have than a link lists.
      const others = Array.from(
        { length: 18 },
        (_, i) =>
          `pub struct T${i};\nimpl T${i} {\n    pub fn get(&self) -> u32 {\n        ${i}\n    }\n}\n`,
      ).join("");
      writeProject(project, {
        ...SEL_CRATE,
        ".cargo/config.toml": source,
        "src/lib.rs": `${SEL_CRATE["src/lib.rs"]}\npub mod stored;\n`,
        "src/stored.rs": `pub struct RealStore;\nimpl RealStore {\n    pub fn get(&self) -> u32 {\n        1\n    }\n}\npub struct MockStore;\nimpl MockStore {\n    pub fn get(&self) -> u32 {\n        2\n    }\n    pub fn put(&self) {}\n}\n#[cfg(test)]\npub type Store = MockStore;\n#[cfg(not(test))]\npub type Store = RealStore;\npub fn serve(store: &Store) -> u32 {\n    store.get()\n}\nmacro_rules! makes { ($name:ident) => { pub fn $name() {} }; }\nmod pg {\n    pub fn connect() {}\n}\nmod my {\n    makes!(connect);\n}\n#[cfg(feature = "extra")]\nuse pg::connect;\n#[cfg(feature = "fast")]\nuse my::connect;\npub fn opens() {\n    connect();\n}\nmod a {\n    makes!(built);\n}\nmod b {\n    pub fn built() {}\n}\n#[cfg(test)]\nuse a::built;\n#[cfg(not(test))]\nuse b::built;\npub fn builds() {\n    built();\n}\n${others}`,
      });
      const options = { environment, store: "warm.sqlite" };
      const dump = await index(project, root, options);
      if (
        dump.state.state === "unavailable" &&
        /rust-src/.test(dump.state.reason)
      )
        return;
      assert.equal(dump.state.state, "used", JSON.stringify(dump.state));
      assert.deepEqual(dump.state.degraded, [
        "build script of broken did not finish",
        "build script of waits did not finish",
      ]);
      assert.deepEqual(dump.state.unfinishedScripts, [
        {
          package: "broken",
          reason:
            "The moon is missing in broken. … no moon in $MOON_HOME, see RUSTC_WRAPPER",
          waiting: 1,
        },
      ]);
      assert.ok(
        !dump.links.some(
          (l) => l.file === "broken/src/lib.rs" && l.data?.toolchain,
        ),
      );
      const all = (name) =>
        dump.links.filter(
          (l) => l.file === "src/lib.rs" && l.targetName === name,
        );
      const wrong = [];
      for (const [name, want] of [
        ["Backend::b_new", "impl FastB::b_new"],
        ["b.b_run", "impl FastB::b_run"],
        ["h.inner.b_run", "impl FastB::b_run"],
        ["mk().run_t", "impl FastT::run_t"],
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
      assert.deepEqual(wrong, []);
      // What only some builds of a place have is no answer for it: a mock
      // for code that also runs outside tests, the version without a feature
      // for a program that needs it, a build script's version for the rest.
      const outcomes = (file, name) =>
        dump.links
          .filter(
            (l) =>
              l.kind === "calls" && l.file === file && l.targetName === name,
          )
          .sort((a, b) => a.range.start - b.range.start)
          .map((l) => l.data.toolchainOutcome ?? l.data.toolchain?.origin);
      const differs = "withheld:differs-by-build";
      assert.deepEqual(outcomes("src/lib.rs", "Db::get_db"), [differs]);
      assert.deepEqual(outcomes("src/lib.rs", "service"), [
        differs,
        differs,
        "toolchain",
      ]);
      assert.deepEqual(outcomes("src/bin/needs.rs", "sel::make"), [
        "withheld:switched-off",
      ]);
      for (const name of ["shared::pick", "shared::printed"])
        assert.deepEqual(outcomes("host/src/lib.rs", name), [differs], name);
      // Tests are only ever built with what their dev-dependencies ask for.
      assert.deepEqual(outcomes("host/src/lib.rs", "double::serve"), [
        differs,
        "toolchain",
      ]);
      // A macro of the project can choose between two as well.
      assert.deepEqual(outcomes("host/src/lib.rs", "double::made"), [differs]);
      // So can one that another calls, wherever the other version comes from.
      // One of a dependency is not read: an answer stands when no second
      // version is written.
      for (const [name, want] of [
        ["double::within", differs],
        ["double::clock", differs],
        ["double::tick", differs],
        ["foreign", differs],
        ["alone", "toolchain"],
      ])
        assert.deepEqual(outcomes("host/src/lib.rs", name), [want], name);
      // A condition on a field is none on its type.
      const part = dump.links.find((l) => l.targetName === "double::Part");
      assert.equal(part?.targetSymbol?.identity, "Part");
      assert.deepEqual(outcomes("host/src/sub/mod.rs", "double::serve"), [
        differs,
      ]);
      assert.deepEqual(outcomes("host/tests/whole.rs", "double::serve"), [
        "toolchain",
      ]);
      assert.deepEqual(outcomes("host/src/lib.rs", "shared::plain"), [
        "toolchain",
      ]);
      // A `use` in a macro call hides what a glob brings, in one of two builds.
      assert.deepEqual(outcomes("shared/src/lib.rs", "x.kind"), [differs]);
      // The registry's copy of a package is not the project's own.
      const copy = dump.links.find(
        (l) => l.targetName === "outer::shared::plain",
      );
      assert.deepEqual(
        [copy?.targetSymbol, copy?.libraries?.map((x) => [x.unit, x.symbol])],
        [undefined, [["shared", "plain"]]],
      );
      for (const l of all("Plain::p_go"))
        assert.equal(l.resolution, "resolved");
      writeFileSync(
        join(project, "src/extra.rs"),
        SEL_CRATE["src/extra.rs"] +
          "\npub fn extra_two() -> u32 {\n    crate::plain()\n}\n",
      );
      // A requirement on a macro call's item sees a change in the call.
      const read = (file, use) => {
        const store = openSqliteGraphStore(join(root, file), "tc");
        try {
          return use(store, graphView(store, []));
        } finally {
          close(store);
        }
      };
      // What only one build has stays open, and is a possible target.
      const made = dump.links.find((l) => l.targetName === "double::made");
      read("warm.sqlite", (store) => {
        const [target] = findSymbols(store).filter(({ id }) =>
          made.data.targets.includes(id),
        );
        assert.deepEqual(
          possibleCalls(store, target, 10).map(({ matchKind, link }) => [
            matchKind,
            link.targetName,
            link.resolution,
          ]),
          [["target-hint", "double::made", "unresolved"]],
        );
        // One target known of more than are listed rules no other out for a
        // plan, and another name is none of them.
        const get = dump.links.find((l) => l.targetName === "store.get");
        assert.ok(get.data.targetCount > 16 && get.data.targets.length === 1);
        const reaches = (identity, link = openLink(get)) =>
          couldReach(
            link,
            "calls",
            recordCode(
              findSymbols(store).filter((one) => one.identity === identity),
            ),
          );
        assert.deepEqual(
          ["get", "put"].flatMap((name) =>
            ["RealStore", "MockStore"].map((type) =>
              reaches(`impl ${type}::${name}`),
            ),
          ),
          [true, true, false, false],
        );
        // A list that holds every declaration does, whoever has the name.
        const whole = openLink({
          ...get,
          data: {
            targets: get.data.targets.map(() => "another"),
            uncertainty: "conditional-name-may-be-absent; differs-by-build",
          },
        });
        assert.equal(reaches("impl RealStore::get", whole), false);
        // One a macro makes is no declaration such a list could hold.
        for (const [name, identity] of [
          ["connect", "my::connect"],
          ["built", "a::built"],
        ]) {
          const call = dump.links.find(
            (l) =>
              l.file === "src/stored.rs" &&
              l.kind === "calls" &&
              l.targetName === name,
          );
          assert.ok(
            call.targetSymbol?.identity === identity ||
              reaches(identity, openLink(call)),
            JSON.stringify(call),
          );
        }
      });
      const partCode = () =>
        read("warm.sqlite", (store, view) => {
          const [symbol] = findSymbols(store, { name: "Part" });
          return [view.fingerprint(symbol).body, view.text(symbol)];
        });
      const before = partCode();
      const double = join(project, "double/src/lib.rs");
      writeFileSync(
        double,
        readFileSync(double, "utf8").replace("pub mock: u8", "pub mock: u16") +
          "// नाम\n",
      );
      const warm = await index(project, root, options);
      const after = partCode();
      assert.notEqual(after[0], before[0]);
      assert.match(after[1], /^same! \{ pub struct Part \{.* u16 \} \}$/);
      const cold = await index(project, root, {
        environment,
        store: "cold.sqlite",
      });
      assert.equal(warm.state.state, "used");
      sameRows(warm, cold);
      // Started where the variables are not set, as a server can be: the run
      // that had them is kept.
      const { MOON_HOME, MOON_PATH, MOON_KEY, ...bare } = environment;
      assert.ok(MOON_HOME && MOON_PATH);
      // What a script prints to Cargo stays in the run's own record.
      assert.ok(!JSON.stringify([warm, cold]).includes(MOON_KEY));
      for (const name of ["warm.sqlite", "cold.sqlite"])
        assert.ok(!readFileSync(join(root, name)).includes(MOON_KEY));
      const elsewhere = await index(project, root, {
        ...options,
        environment: bare,
      });
      assert.equal(elsewhere.state.cached, true);
      // What only rust-analyzer knows goes with it.
      const items = (of) => of.links.filter((l) => l.data?.macroCall).length;
      const without = await index(project, root, {
        ...options,
        toolchains: null,
      });
      assert.deepEqual([items(cold), items(without)], [9, 0]);
      // So a version planned from the module does not see it come or go.
      const planned = (file) =>
        read(file, (store, view) => {
          const [symbol] = findSymbols(store, {
            file: "double/src/lib.rs",
            kind: "module",
          }).filter(({ key }) => key === "file");
          return heldCode(store, view, symbol);
        });
      assert.equal(planned("warm.sqlite"), planned("cold.sqlite"));
      // A requirement on such an item cannot be checked without the
      // toolchain's answers, which the warm graph no longer has. Its code is
      // not gone.
      const link = read("cold.sqlite", (store, view) => {
        const [symbol] = findSymbols(store, { name: "Part" });
        return {
          symbol: symbolReference(view, symbol),
          fingerprint: view.fingerprint(symbol),
          twins: [],
        };
      });
      const state = (file, symbol = link.symbol) =>
        read(
          file,
          (_, view) => resolveOne({ ...link, symbol }, view, [], true).state,
        );
      assert.equal(state("cold.sqlite"), "ok");
      assert.equal(state("warm.sqlite"), "unverifiable");
      // Marks belong to a name as its letters do.
      assert.equal(
        state("warm.sqlite", { ...link.symbol, name: "नाम" }),
        "unverifiable",
      );
      assert.equal(
        state("warm.sqlite", { ...link.symbol, name: "Gone" }),
        "missing",
      );
      const roots = join(root, "roots");
      writeProject(roots, {
        ...ROOTS,
        "a/.cargo/config.toml": source,
        "b/.cargo/config.toml": `${source}[env]\n"DATA.DIR" = { value = "data", relative = true }\n`,
      });
      const several = await index(roots, root, { environment });
      assert.ok(!("unfinishedScripts" in several.state));
      const answer = (file, name) => {
        const l = several.links.find(
          (x) => x.file === file && x.targetName === name,
        );
        return [
          l.targetSymbol?.file,
          l.libraries?.map((x) => [x.unit, x.version, x.versionSource]),
        ];
      };
      assert.deepEqual(answer("a/src/lib.rs", "shared::plain"), [
        "a/shared/src/lib.rs",
        undefined,
      ]);
      assert.deepEqual(answer("a/src/lib.rs", "outer::shared::plain"), [
        undefined,
        [["shared", "0.1.0", "a/Cargo.lock"]],
      ]);
      // Which of the two is not told here: no answer.
      assert.deepEqual(answer("b/src/lib.rs", "shared::plain"), [
        undefined,
        undefined,
      ]);
    });
  },
);

describe("real Rust toolchain", { concurrency: false }, () => {
  for (const args of cases) nodeTest(...args);
});
