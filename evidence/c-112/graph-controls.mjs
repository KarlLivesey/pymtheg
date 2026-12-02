// SPDX-License-Identifier: MIT
// C-112 whole-index controls. A crate shaped like bevy_render: the root
// declares `mod diagnostic;` and builds a plugin tuple whose last element is
// `#[cfg(feature = "control")] diagnostic::RenderDiagnosticsPlugin`. Each
// case is indexed by the stock and candidate build roots with the production
// indexProject, and the file, symbol and link snapshots are summarised.
//   node graph-controls.mjs <stockRoot> <candidateRoot> <empty scratch dir>
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [stockRoot, candidateRoot, scratch] = process.argv
  .slice(2)
  .map((p) => resolve(p));
const sha256 = (v) => createHash("sha256").update(v).digest("hex");

const manifest = (features) =>
  `[package]\nname = "render"\nversion = "0.1.0"\nedition = "2024"\n\n[features]\n${features}`;
const root = (element) => `mod diagnostic;
pub struct StoragePlugin;
pub fn plugins() {
    let _set = (
        StoragePlugin,
${element}
    );
}
`;
const diagnostic = "pub struct RenderDiagnosticsPlugin;\npub struct Unused;\n";
const conditioned =
  '        #[cfg(feature = "control")]\n        diagnostic::RenderDiagnosticsPlugin,';
const cases = {
  enabled: {
    "Cargo.toml": manifest('default = ["control"]\ncontrol = []\n'),
    "src/lib.rs": root(conditioned),
  },
  disabled: {
    "Cargo.toml": manifest("control = []\n"),
    "src/lib.rs": root(conditioned),
  },
  multipleAttributes: {
    "Cargo.toml": manifest(
      'default = ["control"]\ncontrol = []\nsecond = []\n',
    ),
    "src/lib.rs": root(
      '        #[cfg(feature = "control")]\n        #[cfg(feature = "second")]\n        diagnostic::RenderDiagnosticsPlugin,',
    ),
  },
  ordinaryTuple: {
    "Cargo.toml": manifest("control = []\n"),
    "src/lib.rs": root("        diagnostic::RenderDiagnosticsPlugin,"),
  },
  malformed: {
    "Cargo.toml": manifest("control = []\n"),
    "src/lib.rs": root('        #[cfg(feature = "control")]'),
  },
};

async function load(buildRoot) {
  const read = (name) =>
    import(pathToFileURL(join(buildRoot, "dist", name)).href);
  const core = await read("graph/index.js");
  const { default: rust } = await read("graph/languages/rust/index.js");
  return { core, rust };
}

async function index({ core, rust }, project) {
  const store = new core.SqliteGraphStore(":memory:", "c112-control");
  try {
    const registry = new core.LanguageRegistry([rust]);
    const report = await core.indexProject(project, registry, store);
    assert.deepEqual(report.analysisErrors ?? [], []);
    assert.deepEqual(report.resolutionErrors ?? [], []);
    const files = store.files();
    const symbols = store.findSymbols();
    const links = store.links();
    const byId = new Map(symbols.map((s) => [s.id, s]));
    return {
      snapshotSha256: sha256(JSON.stringify({ files, symbols, links })),
      files: files
        .filter((f) => f.path.endsWith(".rs"))
        .map((f) => ({ path: f.path, status: f.status ?? f.result?.status })),
      symbolCount: symbols.length,
      linkCount: links.length,
      plugin: links
        .filter((l) => /RenderDiagnosticsPlugin$/.test(l.targetName))
        .map((l) => ({
          file: l.file,
          kind: l.kind,
          targetName: l.targetName,
          resolution: l.resolution,
          target: l.targetId
            ? `${byId.get(l.targetId)?.file}:${byId.get(l.targetId)?.identity}`
            : null,
          conditions: l.data?.conditions ?? null,
        })),
    };
  } finally {
    store.close();
  }
}

const builds = {
  stock: await load(stockRoot),
  candidate: await load(candidateRoot),
};
const receipts = [];
for (const [name, files] of Object.entries(cases)) {
  const project = join(scratch, name);
  for (const [path, text] of Object.entries({
    ...files,
    "src/diagnostic/mod.rs": diagnostic,
  })) {
    await mkdir(dirname(join(project, path)), { recursive: true });
    await writeFile(join(project, path), text);
  }
  const row = { name };
  for (const [build, loaded] of Object.entries(builds))
    row[build] = await index(loaded, project);
  row.identicalSnapshot =
    row.stock.snapshotSha256 === row.candidate.snapshotSha256;
  receipts.push(row);
}
console.log(JSON.stringify(receipts, null, 2));
