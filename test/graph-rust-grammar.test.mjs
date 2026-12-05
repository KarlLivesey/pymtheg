// SPDX-License-Identifier: MIT
// Rust shapes the vendored grammar reads (tree-sitter-rust v0.24.2 + upstream
// PRs + our patches 0007-0017), and the ones it still cannot read. Every
// fixture is valid Rust, checked with rustc below when it is installed
// (edition from the fixture's first line; "nightly" fixtures with
// RUSTC_BOOTSTRAP=1). A readable fixture gives its symbols and links; an
// unreadable one fails as a whole file with no symbols or links.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  indexProject,
  LanguageRegistry,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import rust from "../dist/graph/languages/rust/index.js";
import * as graphStore from "../dist/graph/store.js";

const fixture = new URL("./fixtures/rust-grammar/", import.meta.url).pathname;
const read = (dir, name) => readFileSync(join(fixture, dir, name), "utf8");
const edition = (text) => /^\/\/ edition (\d+)/.exec(text)?.[1] ?? "2024";
const files = (dir) =>
  readdirSync(join(fixture, dir))
    .filter((name) => name.endsWith(".rs"))
    .sort();
const rustc = spawnSync("rustc", ["--version"], { encoding: "utf8" });

/** Index a project; links are reported by their source text in src/lib.rs. */
async function index(project) {
  const root = mkdtempSync(join(tmpdir(), "pymtheg-rust-grammar-"));
  const store = openSqliteGraphStore(":memory:", "grammar");
  try {
    for (const [path, text] of Object.entries(project)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    const report = await indexProject(
      root,
      new LanguageRegistry([rust]),
      graphStore.graphStorage(store),
    );
    const symbols = graphStore.findSymbols(store);
    const byId = new Map(symbols.map((s) => [s.id, s]));
    const text = project["src/lib.rs"];
    const links = graphStore
      .links(store)
      .filter((l) => l.file === "src/lib.rs" && l.kind !== "contains")
      .map((l) => {
        const target = byId.get(l.targetId);
        return {
          kind: l.kind,
          name: l.targetName,
          at: text.slice(l.range.start, l.range.end),
          target: target ? `${target.kind}:${target.identity}` : null,
          file: target?.file,
          conditions: l.data?.conditions ?? [],
        };
      });
    return { report, symbols, links };
  } finally {
    graphStore.close(store);
    rmSync(root, { recursive: true, force: true });
  }
}
const indexFixture = (dir, name) => {
  const text = read(dir, name);
  return index({
    "Cargo.toml": `[package]\nname="app"\nedition="${edition(text)}"\nversion="0.1.0"\n`,
    "src/lib.rs": text,
  });
};
const own = (symbols) =>
  symbols
    .filter((s) => s.file === "src/lib.rs")
    .filter((s) => !["file", "module"].includes(s.kind))
    .map((s) => `${s.kind}:${s.identity}`)
    .sort();
const targets = (links, kind, at) =>
  links.filter((l) => l.kind === kind && l.at === at).map((l) => l.target);

test(
  "every grammar fixture is valid Rust (rustc, its edition)",
  { skip: rustc.status !== 0 && "rustc not installed" },
  () => {
    const out = mkdtempSync(join(tmpdir(), "pymtheg-rustc-"));
    try {
      for (const dir of ["fixed", "remaining", "ordinary"])
        for (const name of files(dir)) {
          const text = read(dir, name);
          const run = spawnSync(
            "rustc",
            [
              ...["--edition", edition(text), "--crate-type", "lib"],
              ...["--emit=metadata", "-A", "warnings"],
              ...["--crate-name", "fixture", "--out-dir", out],
              join(fixture, dir, name),
            ],
            {
              encoding: "utf8",
              env: /^\/\/ [^\n]*\bnightly\b/.test(text)
                ? { ...process.env, RUSTC_BOOTSTRAP: "1" }
                : process.env,
            },
          );
          assert.equal(run.status, 0, `${dir}/${name}: ${run.stderr}`);
        }
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  },
);

// [fixture, its own symbols (or null to skip), { "kind text": targets }]
const readable = [
  [
    "raw_variable.rs", // `&raw` on a variable named raw; raw borrows still are
    [
      "function:borrows",
      "function:checksum",
      "function:decode",
      "function:frame_len",
      "function:text_len",
      "struct:Frame",
    ],
    {
      "calls checksum": ["function:checksum", "function:checksum"],
      "types Frame": ["struct:Frame"],
    },
  ],
  [
    "unsafe_extern.rs", // edition-2024 FFI: unsafe extern, #[link], variadics
    [
      "function:cos",
      "function:cosine",
      "function:length",
      "function:printf",
      "function:shout",
      "function:strlen",
      "static:errno",
    ],
    {
      "calls printf": ["function:printf"],
      "calls strlen": ["function:strlen"],
      "calls cos": ["function:cos"],
    },
  ],
  [
    "cfg_pattern_fields.rs", // #[cfg] on struct-pattern fields
    [
      "enum:Event",
      "function:count",
      "function:id",
      "function:retries",
      "function:summary",
      "struct:Config",
      "variant:Event::Open",
    ],
    {
      "calls count": ["function:count"],
      "patterns Config": ["struct:Config", "struct:Config"],
      "patterns Event::Open": ["variant:Event::Open"],
    },
  ],
  [
    "small_shapes.rs", // unit struct where, ~ in macros, `as T <=`, foreign types
    [
      "const:N",
      "function:fits",
      "function:same",
      "macro:approx",
      "struct:AssertSend",
      "type:Opaque",
      "type:size_t",
    ],
    { "macros approx": ["macro:approx"], "types size_t": ["type:size_t"] },
  ],
  [
    "raw_type_name.rs", // `raw` as a type name
    ["function:f", "function:p", "struct:raw"],
    { "types raw": ["struct:raw", "struct:raw"] },
  ],
  ["raw_at_binding.rs", ["function:f"], {}],
  [
    "safe_items.rs", // `safe fn` / `safe static`; `safe` stays a name
    [
      "function:abs",
      "function:magnitude",
      "function:safe",
      "function:strlen",
      "function:zone",
      "macro:safe",
      "static:timezone",
      "struct:Options",
    ],
    {
      "calls abs": ["function:abs"],
      "values timezone": ["static:timezone"],
      "calls self::safe": ["function:safe"],
      "macros safe": ["macro:safe"],
    },
  ],
  [
    "safe_fn_in_extern.rs",
    ["function:abs", "function:strlen", "static:errno"],
    {},
  ],
  [
    "primitive_named_macro.rs", // `str![…]` is an ordinary macro invocation
    ["function:check", "function:expected", "macro:keep", "macro:str"],
    {
      "macros str": ["macro:str", "macro:str"],
      "calls expected": ["function:expected"],
      "macros keep": ["macro:keep"],
    },
  ],
  [
    "dyn_lifetime_first.rs", // `dyn 'a + Code` keeps the trait reference
    [
      "function:boxed",
      "function:run",
      "impl:impl Code for Diagnostic",
      "method:Code::code",
      "method:impl Code for Diagnostic::code",
      "struct:Diagnostic",
      "trait:Code",
      "type:Handler",
    ],
    {
      "types Code": ["trait:Code", "trait:Code"],
      "calls boxed": ["function:boxed"],
      "types Handler": ["type:Handler"],
    },
  ],
  [
    "param_two_attributes.rs", // attributes on parameters hide nothing
    null,
    {
      "types Visual": ["struct:Visual", "struct:Visual"],
      "calls depth_of": ["function:depth_of"],
      "values visual": ["function:f"],
      "values extra": ["function:f"],
    },
  ],
  [
    "attr_closure_param.rs",
    null,
    {
      "calls unused_variables": ["function:unused_variables"],
      "types Client": ["struct:Client", "struct:Client", "struct:Client"],
      "calls c.native": ["method:impl Client::native"],
      "values redirects": ["function:build"],
    },
  ],
  [
    "box_patterns.rs", // nightly: box patterns bind their inner pattern
    null,
    {
      "patterns ApiError::CacheDisabled": ["variant:ApiError::CacheDisabled"],
      "patterns ApiError::Other": ["variant:ApiError::Other"],
      "calls report": ["function:report", "function:report"],
      // `box message` binds `message`: the receiver is that binding.
      "calls message": ["function:message"],
      "calls message.len": [null],
    },
  ],
  [
    "where_dyn.rs", // `where dyn Trait: Bound` reads both traits
    null,
    {
      "types Selector": ["trait:Selector", "trait:Selector"],
      "types VersionSelector": ["trait:VersionSelector"],
      "calls choose": ["function:choose"],
    },
  ],
  [
    "turbofish_struct_pattern.rs",
    null,
    {
      "patterns Payload": ["struct:Payload"],
      "patterns inner::S": ["struct:inner::S"],
      "patterns E::V": ["variant:E::V"],
      "patterns inner::W": ["struct:inner::W"],
      "patterns En::W": ["variant:En::W"],
      "values x": ["function:g"],
      "calls describe": ["function:describe"],
    },
  ],
  ["turbofish_primitive_name.rs", null, { "calls char": ["function:char"] }],
  [
    "turbofish_primitive_others.rs",
    null,
    { "calls u8": ["function:u8"], "calls str": ["function:str"] },
  ],
  ["impl_plus_for_bound.rs", null, { "types B": ["trait:B", "trait:B"] }],
  ["dyn_plus_for_bound.rs", null, { "types B": ["trait:B"] }],
  [
    "numbered_field_pattern.rs",
    null,
    { "patterns Hex": ["struct:Hex"], "values value": ["function:f"] },
  ],
  ["turbofish_in_type.rs", null, { "types Wrapper": ["struct:Wrapper"] }],
  ["leading_colon_generic_arg.rs", ["function:f"], {}],
  [
    "negative_const_generic_arg.rs",
    null,
    { "types R": ["struct:R", "struct:R"] },
  ],
  [
    "bounded_associated_default.rs",
    null,
    { "types Bound": ["trait:Bound", "trait:Bound"] },
  ],
  ["unit_type_where_bound.rs", null, { "types Tr": ["trait:Tr", "trait:Tr"] }],
  [
    "closure_trailing_parameter_comma.rs",
    null,
    { "calls one": ["function:one"] },
  ],
];

test("readable grammar fixtures give their symbols and links", async () => {
  for (const [name, symbols, expected] of readable) {
    const g = await indexFixture("fixed", name);
    assert.deepEqual(g.report.failed, [], name);
    if (symbols) assert.deepEqual(own(g.symbols), symbols, name);
    for (const [key, want] of Object.entries(expected)) {
      const [kind, at] = key.split(" ");
      assert.deepEqual(targets(g.links, kind, at), want, `${name} ${key}`);
    }
  }
});

test("a fixture the vendored grammar still rejects fails as a whole file", async () => {
  for (const name of files("remaining")) {
    const g = await indexFixture("remaining", name);
    assert.deepEqual(g.report.failed, ["src/lib.rs"], name);
    assert.deepEqual(own(g.symbols), [], name);
    assert.deepEqual(g.links, [], name);
  }
});

test("a cfg on a tuple or array element belongs to that element's link", async () => {
  // Shaped like Bevy's bevy_render root: the plugin tuple ends with
  // `#[cfg(feature = "tracing-tracy")] diagnostic::RenderDiagnosticsPlugin`.
  const g = await index({
    "Cargo.toml":
      '[package]\nname = "render"\nversion = "0.1.0"\nedition = "2024"\n[features]\ndefault = ["tracing-tracy"]\ntracing-tracy = []\nsecond = []\n',
    "src/lib.rs": `mod diagnostic;
pub struct StoragePlugin;
pub struct ViewPlugin;
pub fn storage_id() -> u8 { 1 }
pub fn plugins() {
    let _set = (
        StoragePlugin,
        #[cfg(feature = "tracing-tracy")]
        diagnostic::RenderDiagnosticsPlugin,
    );
    let _two = (
        StoragePlugin,
        #[cfg(feature = "tracing-tracy")]
        #[cfg(feature = "second")]
        diagnostic::TracyPlugin
    );
    let _first = (#[cfg(feature = "second")] ViewPlugin, StoragePlugin);
    let _ids = [storage_id(), #[cfg(feature = "second")] diagnostic::diagnostic_id()];
}
`,
    "src/diagnostic/mod.rs":
      "pub struct RenderDiagnosticsPlugin;\npub struct TracyPlugin;\npub fn diagnostic_id() -> u8 { 2 }\n",
  });
  assert.deepEqual(g.report.failed, []);
  const named = (name) =>
    g.links.filter((l) => l.name === name).map((l) => [l.target, l.conditions]);
  const tracy = 'feature="tracing-tracy"';
  const second = 'feature="second"';
  assert.deepEqual(named("diagnostic::RenderDiagnosticsPlugin"), [
    ["struct:RenderDiagnosticsPlugin", [tracy]],
  ]);
  assert.deepEqual(named("diagnostic::TracyPlugin"), [
    ["struct:TracyPlugin", [tracy, second]],
  ]);
  assert.deepEqual(
    named("StoragePlugin").map(([, c]) => c),
    [[], [], []],
  );
  assert.deepEqual(named("ViewPlugin"), [["struct:ViewPlugin", [second]]]);
  assert.deepEqual(named("diagnostic::diagnostic_id"), [
    ["function:diagnostic_id", [second]],
  ]);
  // Malformed tuple attributes still fail the file.
  for (const tuple of [
    '(1u8, #[cfg(feature = "second")])',
    '(1u8 #[cfg(feature = "second")] 2u8)',
    '(1u8, #![cfg(feature = "second")] 2u8)',
  ]) {
    const result = await rust.parse({
      path: "src/lib.rs",
      text: `pub fn f() {\n    let _t = ${tuple};\n}\n`,
    });
    assert.equal(result.status, "failed", tuple);
    assert.deepEqual(result.links, [], tuple);
  }
});
