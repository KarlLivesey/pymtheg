// Keep the corpus receipt on its frozen build; prove scoped base integration.
import assert from "node:assert/strict";
import {
  readFileSync,
  readdirSync,
  lstatSync,
  existsSync,
  writeFileSync,
} from "node:fs";
import { join, posix } from "node:path";
import { createHash } from "node:crypto";
const [frozen, output, logPath] = process.argv.slice(2);
const tree = process.cwd(),
  sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const inventory = JSON.parse(
  readFileSync("evidence/c-88/review-ts-source-inventory.json"),
);
for (const entry of inventory)
  assert.equal(sha(entry.path), entry.sha256, entry.path);
const walk = (root, p = "") =>
  readdirSync(join(root, p))
    .sort()
    .flatMap((n) => {
      const q = posix.join(p, n);
      return lstatSync(join(root, q)).isDirectory() ? walk(root, q) : [q];
    });
const folder = "dist/graph/languages/typescript",
  before = walk(join(frozen, folder)),
  after = walk(join(tree, folder));
assert.deepEqual(after, before);
for (const p of before)
  assert.equal(sha(join(tree, folder, p)), sha(join(frozen, folder, p)), p);
assert.equal(
  sha(join(tree, "package-lock.json")),
  sha(join(frozen, "package-lock.json")),
);
assert.equal(
  sha(join(tree, "node_modules/typescript/lib/typescript.js")),
  sha(join(frozen, "node_modules/typescript/lib/typescript.js")),
);
const digest = (root) => {
  const h = createHash("sha256");
  const add = (p) => {
    if (lstatSync(join(root, p)).isDirectory()) {
      for (const n of readdirSync(join(root, p)).sort()) add(posix.join(p, n));
    } else {
      const b = readFileSync(join(root, p));
      h.update(JSON.stringify([p, b.length])).update(b);
    }
  };
  for (const p of ["package.json", "package-lock.json", "dist", "grammars"])
    if (existsSync(join(root, p))) add(p);
  return h.digest("hex");
};
assert.equal(
  digest(frozen),
  "222b1a28fceaa920a8dee4da84414810a9b6c7ebc74d0d773cc0f98889a65a51",
);
const log = readFileSync(logPath, "utf8");
for (const expected of [
  /ℹ pass 145\b/,
  /ℹ fail 0\b/,
  /ℹ skipped 0\b/,
  /All matched files use Prettier code style!/,
])
  assert.match(log, expected);
const result = {
  frozenReplayBase: "77d94ca767e3867220a68560472d983d6566b82c",
  frozenBuildSha256: digest(frozen),
  integratedMain: "0855aa70503c1bc81b28b620d6059f9d83344e92",
  integratedProductCommit: "6f00437982328b429367b83edf960deb5aaa28ff",
  integratedBuildSha256: digest(tree),
  typescriptSourceFilesCompared: inventory.length,
  typescriptCompiledFilesCompared: before.length,
  typescriptSourceAndCompiledBytesEqual: true,
  lockAndCompilerBytesEqual: true,
  coreBuild: "passed",
  format: "passed",
  focusedTests: { passed: 145, failed: 0, skipped: 0 },
  corpusReplayAttribution:
    "frozen build only; Rust-only integration has no captured Rust inputs",
};
writeFileSync(output, JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify(result));
