// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [product, scratch] = process.argv.slice(2);
const load = (file) =>
  import(pathToFileURL(resolve(product, "dist/graph", file)));
const { indexProject, LanguageRegistry, SqliteGraphStore } =
  await load("index.js");
const { default: rust } = await load("languages/rust/index.js");

const guard = 'dylint_lib = "perfectionist"';
const cfgAttr = (value, gate = guard) => `#![cfg_attr(${gate}, ${value})]`;
const feature = cfgAttr("feature(register_tool)");
const registration = cfgAttr("register_tool(perfectionist)");
const pair = feature + "\n" + registration;
const manifest =
  '[package]\nname = "probe"\nversion = "0.1.0"\nedition = "2024"\n';
const marker = "pub struct Marker;";
const cases = [
  {
    name: "crate-library",
    text: pair,
    exempt: true,
    marker: true,
    descendants: true,
  },
  {
    name: "crate-binary",
    path: "src/main.rs",
    text: pair,
    exempt: true,
    marker: true,
  },
  {
    name: "qualified",
    text: feature + "\n" + cfgAttr("attrs::register_tool(perfectionist)"),
    kind: "attrs::register_tool",
  },
  { name: "malformed", text: feature + "\n" + cfgAttr("register_tool(123)") },
  {
    name: "different-guard",
    text:
      cfgAttr("feature(register_tool)", 'feature = "diagnostic"') +
      "\n" +
      registration,
  },
  {
    name: "different-paired-guard",
    text:
      cfgAttr("feature(register_tool)", 'feature = "diagnostic"') +
      "\n" +
      cfgAttr("register_tool(perfectionist)", 'feature = "diagnostic"'),
  },
  { name: "missing-pair", text: registration },
  { name: "named-competitor", text: pair + "\nuse attrs::register_tool;" },
  {
    name: "feature-alias",
    text: pair + "\nuse attrs::foreign as feature;",
    marker: true,
  },
  {
    name: "macro-use",
    text: pair + "\n#[macro_use] extern crate attrs;",
    marker: true,
  },
  { name: "unverified-target", text: pair, noManifest: true, marker: true },
  { name: "non-root", text: pair, path: "src/child.rs", marker: true },
];
async function put(root, path, text) {
  const file = join(root, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text + "\n");
}
await mkdir(scratch, { recursive: true });
const receipts = [];
for (const fixture of cases) {
  const { name, marker: expectedMarker = false, exempt = false } = fixture;
  const path = fixture.path ?? "src/lib.rs";
  const root = await mkdtemp(join(scratch, name + "-"));
  const store = new SqliteGraphStore(":memory:", "c96-" + name);
  try {
    if (!fixture.noManifest) await put(root, "Cargo.toml", manifest);
    await put(
      root,
      path,
      fixture.text +
        "\n" +
        marker +
        (fixture.descendants ? "\nmod child; pub use child::Inherited;" : ""),
    );
    if (name === "non-root") await put(root, "src/lib.rs", "mod child;");
    if (fixture.descendants)
      await put(root, "src/child.rs", "pub struct Inherited;");
    const registry = new LanguageRegistry([rust]);
    const parsed = await rust.parse({
      path,
      text: fixture.text + "\n" + marker,
    });
    const proof = !!parsed.data?.c96PairedOrigin;
    assert.equal(proof, expectedMarker, name + " syntax proof");
    const cold = await indexProject(root, registry, store);
    assert.deepEqual(
      [...cold.errors, ...cold.analysisErrors, ...cold.resolutionErrors],
      [],
      name,
    );
    const symbol = store
      .findSymbols()
      .find((s) => s.file === path && s.name === "Marker");
    assert.ok(symbol, name);
    const opaque = symbol.data?.opaqueAttributes ?? [];
    assert.equal(
      opaque.includes(fixture.kind ?? "register_tool"),
      !exempt,
      name,
    );
    const descendant =
      fixture.descendants &&
      store.findSymbols().find((s) => s.name === "Inherited");
    if (fixture.descendants) {
      assert.ok(descendant, name);
      assert.deepEqual(descendant.data?.opaqueAttributes ?? [], [], name);
      assert.equal(
        store.links().find((l) => l.targetName === "child::Inherited")
          ?.resolution,
        "resolved",
        name,
      );
    }
    const coldLinks = store.links();
    const warm = await indexProject(root, registry, store);
    assert.deepEqual(store.links(), coldLinks, name + " warm rows");
    assert.ok(warm.unchanged > 0, name + " warm");
    receipts.push({ name, proof, exempt, opaque, unchanged: warm.unchanged });
  } finally {
    store.close();
  }
}
console.log(JSON.stringify(receipts, null, 2));
