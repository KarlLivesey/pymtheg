// SPDX-License-Identifier: MIT
// Use a writable copy of the exact Embassy checkout. Keep its tree intact.
import "../../test/isolated-config.mjs";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { executeGraph } from "../../dist/graph/commands.js";
import { LanguageRegistry } from "../../dist/graph/registry.js";
import { SqliteGraphStore } from "../../dist/graph/store.js";
import rust from "../../dist/graph/languages/rust/index.js";
import { initializeWorkspace } from "../../dist/project/workspace.js";
import { storagePath } from "../../dist/storage/local.js";

const root = resolve(process.argv[2]);
const manifest = "cyw43-firmware/Cargo.toml";
const firmware = "cyw43-firmware/src/bin/write_nvrams.rs";
const sibling = "embassy-futures/src/lib.rs";
const registry = new LanguageRegistry([
  { ...rust, extensions: [], patterns: [firmware, sibling] },
]);
await initializeWorkspace(root, undefined, { trust: "trusted" });
const select = (enabled) =>
  writeFile(
    storagePath(root, "settings"),
    JSON.stringify({
      version: 1,
      scenarios: {},
      graph: { rustManifest: manifest, toolchain: { rust: enabled } },
    }),
  );
const index = () => executeGraph({ command: "index", root }, { registry });
const rows = () => {
  const db = new SqliteGraphStore(storagePath(root, "graph"));
  try {
    return db.moduleLinks("rust").sort((a, b) => a.id.localeCompare(b.id));
  } finally {
    db.close();
  }
};
const atLevel2 = (l) =>
  l.resolution === "resolved" ||
  (l.resolution === "library" &&
    (l.libraries?.[0]?.symbol ||
      (l.kind === "imports" &&
        l.libraries?.[0]?.unit.replaceAll("-", "_") === l.targetName)));

await select(false);
assert.equal((await index()).sync.complete, true);
const sourceOnly = rows();
await select(true);
const cold = await index();
assert.equal(cold.sync.complete, true);
assert.equal(cold.toolchain.rust.state, "used", cold.toolchain.rust.reason);
const withRoute = rows();
assert.deepEqual(
  withRoute.filter((l) => l.file === sibling),
  sourceOnly.filter((l) => l.file === sibling),
);
const bare = sourceOnly.filter((l) => l.file === firmware);
const used = withRoute.filter((l) => l.file === firmware);
assert.equal(used.length, bare.length);
const gained = used.filter((row, i) => atLevel2(row) && !atLevel2(bare[i]));
assert.ok(gained.length > 0);
const selection = (l) =>
  (l.data.toolchain ?? l.data.toolchainLibrary)?.selection;
assert.ok(gained.every((l) => ["seen", "none-seen"].includes(selection(l))));
const warm = await index();
assert.equal(warm.toolchain.rust.state, "used");
assert.equal(warm.toolchain.rust.cached, true);
assert.deepEqual(rows(), withRoute);
await select(false);
assert.equal((await index()).sync.complete, true);
assert.deepEqual(rows(), sourceOnly);
console.log(
  JSON.stringify(
    {
      pin: "41d7b34f69fa530d30439516dced774eedebcd02",
      file: firmware,
      configuration: cold.toolchain.rust.configuration,
      links: used.length,
      level2SourceOnly: bare.filter(atLevel2).length,
      level2WithRoute: used.filter(atLevel2).length,
      upgradedSeen: gained.filter((l) => selection(l) === "seen").length,
      upgradedNoneSeen: gained.filter((l) => selection(l) === "none-seen")
        .length,
      siblingRows: withRoute.filter((l) => l.file === sibling).length,
      warmCacheHit: warm.toolchain.rust.cached,
      restoredSourceOnlyRows: sourceOnly.length,
    },
    null,
    2,
  ),
);
