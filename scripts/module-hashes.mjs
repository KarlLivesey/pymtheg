// SPDX-License-Identifier: MIT
// Build step: writes the SHA-256 of each language module's own source tree
// (src/graph/languages/<id>/**, shipped data included) to the built output.
// The module's effective version carries a short form of it, so any source
// change re-analyses that module's files in existing stores
// (src/graph/languages/module-version.ts).
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const root = "src/graph/languages";
const hashes = {};
for (const entry of readdirSync(root, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const dir = join(root, entry.name);
  const paths = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((file) => file.isFile())
    .map((file) => relative(dir, join(file.parentPath, file.name)).split("\\").join("/"))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const hash = createHash("sha256");
  for (const path of paths) {
    const bytes = readFileSync(join(dir, path));
    // Length-prefixed (path, bytes) pairs, so no two file lists hash alike.
    hash.update(`${Buffer.byteLength(path)}:${path}:${bytes.length}:`);
    hash.update(bytes);
  }
  hashes[entry.name] = hash.digest("hex");
}
mkdirSync("dist/graph/languages", { recursive: true });
writeFileSync("dist/graph/languages/source-hashes.json", `${JSON.stringify(hashes, null, 2)}\n`);
