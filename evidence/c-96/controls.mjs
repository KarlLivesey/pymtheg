// SPDX-License-Identifier: MIT
// Two written spellings of an import with a captured dependency and a local name.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [dist, scratch] = process.argv.slice(2);
const load = (file) => import(pathToFileURL(resolve(dist, file)));
const { indexProject, LanguageRegistry, SqliteGraphStore } =
  await load("graph/index.js");
const { default: rust } = await load("graph/languages/rust/index.js");
const { rustDecisionOrder } = await load("graph/languages/rust/resolve.js");
const registry = new LanguageRegistry([rust]);
const pinEdition = "2024";
const manifest = (name) =>
  `[package]\nname = "${name}"\nedition = "${pinEdition}"\n[lib]\npath = "lib.rs"\n`;
const edge = "pub fn selected() -> u8 { 1 }";
const local = "pub mod edge { pub fn selected() -> u8 { 2 } }";

function compile(cwd, args) {
  const result = spawnSync("rustc", ["--edition", pinEdition, ...args], {
    cwd,
    encoding: "utf8",
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  return {
    exit: result.status,
    errorCodes: [...new Set(result.stderr.match(/E[0-9]{4}/g) ?? [])].sort(),
  };
}

async function graph(root, reverse) {
  rustDecisionOrder.permute = reverse
    ? (n) => Array.from({ length: n }, (_, i) => n - i - 1)
    : undefined;
  const store = new SqliteGraphStore(":memory:", "c96-lexical");
  try {
    const report = await indexProject(root, registry, store);
    assert.deepEqual(report.analysisErrors, []);
    assert.deepEqual(report.resolutionErrors, []);
    return {
      files: store.files(),
      contexts: store.contexts(),
      symbols: store.findSymbols(),
      links: store.links(),
    };
  } finally {
    store.close();
    rustDecisionOrder.permute = undefined;
  }
}

const results = {};
for (const shape of ["direct", "glob"]) {
  for (const rooted of [false, true]) {
    const label = shape + (rooted ? "-absolute" : "-bare");
    const work = join(scratch, label);
    const root = join(work, "checkout");
    await mkdir(join(root, "edge"), { recursive: true });
    await writeFile(
      join(root, "Cargo.toml"),
      manifest("app") + '[dependencies]\nedge = { path = "edge" }\n',
    );
    await writeFile(join(root, "edge/Cargo.toml"), manifest("edge"));
    await writeFile(join(root, "edge/lib.rs"), edge);
    await writeFile(
      join(root, "lib.rs"),
      [
        shape === "direct"
          ? local
          : `pub mod exports { ${local} }\npub use exports::*;`,
        `pub use ${rooted ? "::" : ""}edge::*;`,
        "pub fn run() -> u8 { selected() }",
      ].join("\n"),
    );

    const dependency = compile(work, [
      "--crate-name",
      "edge",
      "--crate-type",
      "rlib",
      "checkout/edge/lib.rs",
      "-o",
      "libedge.rlib",
    ]);
    assert.equal(dependency.exit, 0);
    const compiler = compile(work, [
      "--crate-name",
      "app",
      "--crate-type",
      "rlib",
      "--extern",
      "edge=libedge.rlib",
      "checkout/lib.rs",
      "-o",
      "libapp.rlib",
    ]);
    const rows = await graph(root, false);
    assert.deepEqual(await graph(root, true), rows);
    const symbols = new Map(rows.symbols.map((symbol) => [symbol.id, symbol]));
    const call = rows.links.find(
      (link) => link.kind === "calls" && link.targetName === "selected",
    );
    assert.ok(call);
    const identity = (id) => {
      const target = symbols.get(id);
      return target ? [target.file, target.identity] : null;
    };
    results[label] = {
      compiler,
      call: {
        resolution: call.resolution,
        target: identity(call.targetId),
        candidates: call.candidates.map((candidate) => identity(candidate.id)),
      },
      orderEqual: true,
    };
  }
}
assert.deepEqual(results["direct-bare"].call.target, [
  "lib.rs",
  "edge::selected",
]);
assert.equal(results["direct-bare"].compiler.exit, 0);
assert.deepEqual(results["glob-bare"].compiler.errorCodes, ["E0659"]);
assert.equal(results["glob-bare"].call.resolution, "unresolved");
for (const shape of ["direct", "glob"]) {
  assert.equal(results[shape + "-absolute"].compiler.exit, 0);
  assert.deepEqual(results[shape + "-absolute"].call.target, [
    "edge/lib.rs",
    "selected",
  ]);
}

// A positive declaration cannot close a glob path when its presence is
// conditional. Return widths make rustc check which written target was used.
const conditional = join(scratch, "conditional-base");
await mkdir(conditional, { recursive: true });
await writeFile(join(conditional, "Cargo.toml"), manifest("conditional"));
await writeFile(
  join(conditional, "lib.rs"),
  `
pub mod alternatives {
    pub mod slot { pub fn selected() -> u8 { 2 } }
}
#[cfg(not(feature = "prefer"))]
pub use alternatives::*;
#[cfg(feature = "prefer")]
mod slot { pub fn selected() -> u16 { 1 } }
pub use slot::*;
#[cfg(feature = "prefer")]
pub fn preferred() -> u16 { selected() }
#[cfg(not(feature = "prefer"))]
pub fn fallback() -> u8 { selected() }
`,
);
const features = {};
for (const prefer of [false, true]) {
  const checked = compile(conditional, [
    "--crate-name",
    "conditional",
    "--crate-type",
    "rlib",
    ...(prefer ? ["--cfg", 'feature="prefer"'] : []),
    "lib.rs",
    "-o",
    "../libconditional.rlib",
  ]);
  assert.equal(checked.exit, 0);
  features[prefer ? "prefer" : "default"] = checked;
}
const conditionalRows = await graph(conditional, false);
assert.deepEqual(await graph(conditional, true), conditionalRows);
const conditionalSymbols = new Map(
  conditionalRows.symbols.map((s) => [s.id, s]),
);
results["conditional-base"] = {
  compiler: features,
  calls: conditionalRows.links
    .filter((link) => link.kind === "calls" && link.targetName === "selected")
    .map((link) => ({
      scope: link.data.scope,
      resolution: link.resolution,
      target: conditionalSymbols.get(link.targetId)?.identity ?? null,
      candidates: link.candidates.map(
        ({ id }) => conditionalSymbols.get(id)?.identity,
      ),
    }))
    .sort((a, b) => a.scope.localeCompare(b.scope)),
  orderEqual: true,
};
console.log(JSON.stringify(results, null, 2));
