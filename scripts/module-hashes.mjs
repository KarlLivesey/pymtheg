// SPDX-License-Identifier: MIT
// Build step: writes, for each language module, the SHA-256 of the sources
// that decide its results to the built output: its own tree
// (src/graph/languages/<id>/**, shipped data included), the shared graph core
// (src/graph/*.ts) and its grammar (grammars/<id>/*.wasm). The module's
// effective version carries a short form of it, so any change there
// re-analyses that module's files in existing stores
// (src/graph/languages/module-version.ts).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Files under `dir` (recursively when asked) that pass `keep`, as sorted paths relative to the checkout. */
function files(dir, { recursive, keep = () => true }) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive, withFileTypes: true })
    .filter((file) => file.isFile() && keep(file.name))
    .map((file) => relative(".", join(file.parentPath, file.name)).split("\\").join("/"))
    .sort(byName);
}

const languages = "src/graph/languages";
const core = files("src/graph", { recursive: false, keep: (name) => name.endsWith(".ts") });
const hashes = {};
for (const entry of readdirSync(languages, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const id = entry.name;
  const inputs = [
    ...files(join(languages, id), { recursive: true }),
    ...core,
    ...files(join("grammars", id), { recursive: false, keep: (name) => name.endsWith(".wasm") }),
  ];
  const hash = createHash("sha256");
  for (const path of inputs) {
    const bytes = readFileSync(path);
    // Length-prefixed (path, bytes) pairs, so no two file lists hash alike.
    hash.update(`${Buffer.byteLength(path)}:${path}:${bytes.length}:`);
    hash.update(bytes);
  }
  hashes[id] = hash.digest("hex");
}
mkdirSync("dist/graph/languages", { recursive: true });
writeFileSync("dist/graph/languages/source-hashes.json", `${JSON.stringify(hashes, null, 2)}\n`);
