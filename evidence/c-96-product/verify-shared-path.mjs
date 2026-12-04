// SPDX-License-Identifier: MIT
// Isolate the landed C-98 lookup guard on a source file from the pinned checkout.
import assert from "node:assert/strict";
import {
  cpSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [product, pin, scratch] = process.argv
  .slice(2)
  .map((path) => resolve(path));
const fixture = join(scratch, "fixture");
const before = join(scratch, "without-parent-path");
const current = join(product, "dist");
mkdirSync(before, { recursive: true });
cpSync(current, join(before, "dist"), { recursive: true });
for (const dir of ["node_modules", "grammars"])
  symlinkSync(join(product, dir), join(before, dir), "dir");
const resolver = join(before, "dist/graph/languages/rust/resolve.js");
const compiled = readFileSync(resolver, "utf8");
const guard = "capturedParentModulePath(path, place.file);";
assert.equal(compiled.split(guard).length, 2);
writeFileSync(resolver, compiled.replace(guard, "false;"));

const shared = "src/server/striped_locks.rs";
const paired = `#![cfg_attr(dylint_lib = "perfectionist", feature(register_tool))]
#![cfg_attr(dylint_lib = "perfectionist", register_tool(perfectionist))]`;
for (const [file, content] of Object.entries({
  "Cargo.toml":
    '[package]\nname = "pnpr-proof"\nedition = "2024"\nversion = "0.1.0"\n',
  "src/lib.rs":
    paired + "\nmod server; pub fn make() { server::StripedLocks::new(); }\n",
  "src/server.rs":
    "mod striped_locks; pub(crate) use striped_locks::StripedLocks;\n",
  "tests/oci_registry.rs":
    '#[path = "../src/server/striped_locks.rs"] mod striped_locks;\n' +
    "fn make() { striped_locks::StripedLocks::new(); }\n",
  [shared]: readFileSync(join(pin, "pnpr/crates/pnpr", shared), "utf8"),
})) {
  const path = join(fixture, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

async function run(dist) {
  const load = (path) => import(pathToFileURL(join(dist, path)));
  const { SqliteGraphStore, LanguageRegistry, indexProject } =
    await load("graph/index.js");
  const { default: rust } = await load("graph/languages/rust/index.js");
  const store = new SqliteGraphStore(":memory:", "c96-shared-path");
  try {
    const report = await indexProject(
      fixture,
      new LanguageRegistry([rust]),
      store,
    );
    assert.deepEqual(
      [...report.errors, ...report.analysisErrors, ...report.resolutionErrors],
      [],
    );
    const symbols = new Map(
      store.findSymbols().map((symbol) => [symbol.id, symbol]),
    );
    return store
      .links()
      .filter(
        (link) =>
          link.kind === "calls" &&
          link.targetName === "striped_locks::StripedLocks::new",
      )
      .map((link) => {
        const target = symbols.get(link.targetId);
        return {
          file: link.file,
          resolution: link.resolution,
          uncertainty: link.data?.uncertainty ?? null,
          target: target ? [target.file, target.identity, target.range] : null,
        };
      });
  } finally {
    store.close();
  }
}

const control = await run(join(before, "dist"));
const production = await run(current);
assert.equal(control.length, 1);
assert.equal(production.length, 1);
assert.equal(control[0].resolution, "unresolved");
assert.equal(production[0].resolution, "resolved");
assert.equal(production[0].target[0], shared);
console.log(JSON.stringify({ control, production }, null, 2));
