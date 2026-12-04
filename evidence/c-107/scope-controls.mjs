// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [pristine, scoped, scratch] = process.argv.slice(2);
async function load(dist) {
  const read = (name) => import(pathToFileURL(resolve(dist, name)));
  const core = await read("graph/index.js");
  const { default: rust } = await read("graph/languages/rust/index.js");
  return { core, rust };
}
const baseline = await load(pristine);
const candidate = await load(scoped);
const manifest = (name) =>
  `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2024"\n`;
const app = `#[derive(pm::D)]
#[mark]
pub struct Item { pub field: u8 }
pub fn read(value: Item) -> u8 { value.field }
`;
const files = {
  "app/Cargo.toml":
    manifest("app") + '[dependencies]\npm = { path = "../pm" }\n',
  "app/src/lib.rs": app,
  "pm/Cargo.toml": manifest("pm") + "[lib]\nproc-macro = true\n",
  "pm/src/lib.rs": `use proc_macro::TokenStream;
#[proc_macro_derive(D, attributes(mark))]
pub fn d(_: TokenStream) -> TokenStream { TokenStream::new() }
#[proc_macro_attribute]
pub fn rewrite(_: TokenStream, item: TokenStream) -> TokenStream { item }
`,
  "spare/Cargo.toml":
    manifest("spare") + '[dependencies]\npm = { path = "../pm" }\n',
  "spare/src/lib.rs": "pub use pm::rewrite as mark;\n",
};
const shared = '#[path = "../../shared.rs"] mod shared;\n';
const cases = {
  disjoint: { changes: {}, skipped: true, reason: null },
  reachable: {
    changes: {
      "app/Cargo.toml":
        files["app/Cargo.toml"] + 'spare = { path = "../spare" }\n',
      "app/src/lib.rs": "use spare::*;\n" + app,
    },
    skipped: false,
    reason: "reachable-alias",
  },
  conditional: {
    changes: {
      "app/Cargo.toml":
        files["app/Cargo.toml"] +
        "[target.'cfg(unix)'.dependencies]\nspare = { path = \"../spare\" }\n",
      "app/src/lib.rs": "#[cfg(unix)] use spare::*;\n" + app,
    },
    skipped: false,
    reason: "reachable-alias",
  },
  shared: {
    changes: {
      "app/src/lib.rs": shared + app,
      "spare/src/lib.rs": shared + files["spare/src/lib.rs"],
      "shared.rs": "pub fn common() {}\n",
    },
    skipped: false,
    reason: "reachable-alias",
  },
  unknownGraph: {
    changes: {
      "app/Cargo.toml": 'target = "unverified"\n' + files["app/Cargo.toml"],
    },
    skipped: false,
    reason: "unknown-dependency-closure",
  },
  nonAlias: {
    changes: {
      "spare/src/lib.rs": "#[macro_export]\nmacro_rules! mark { () => {} }\n",
    },
    skipped: false,
    reason: "non-alias-provider",
  },
};

async function run({ core, rust }, root) {
  globalThis.c107ScopedRuns = [];
  const store = new core.SqliteGraphStore(":memory:", "scope-control");
  try {
    const registry = new core.LanguageRegistry([rust]);
    const report = await core.indexProject(root, registry, store);
    assert.deepEqual(report.analysisErrors ?? [], []);
    assert.deepEqual(report.resolutionErrors ?? [], []);
    return {
      snapshot: {
        files: store.files(),
        symbols: store.findSymbols(),
        links: store.links(),
      },
      scoped: globalThis.c107ScopedRuns,
    };
  } finally {
    store.close();
  }
}

const receipts = [];
for (const [name, { changes, skipped, reason }] of Object.entries(cases)) {
  const root = join(scratch, name);
  for (const [path, content] of Object.entries({ ...files, ...changes })) {
    const destination = join(root, path);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, content);
  }
  const old = await run(baseline, root);
  const now = await run(candidate, root);
  assert.deepEqual(now.snapshot, old.snapshot, name);
  const eligible = now.scoped.flatMap((phase) => phase.examples);
  assert.equal(
    eligible.some((site) => site.name === "mark"),
    skipped,
    name,
  );
  if (reason)
    assert.ok(
      now.scoped.some((phase) => phase.kept[reason]),
      name,
    );
  receipts.push({ name, links: old.snapshot.links.length, scoped: now.scoped });
}
console.log(JSON.stringify(receipts, null, 2));
