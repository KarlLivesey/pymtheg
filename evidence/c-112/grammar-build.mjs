// SPDX-License-Identifier: MIT
// C-112 scratch Rust grammar build. Same inputs and steps as
// grammars/build.mjs and evidence/c-21/grammar-dev.mjs: the pinned upstream
// commit, every manifest patch in order, `tree-sitter generate`,
// `tree-sitter test` and `build --wasm`. An optional extra patch from scratch
// is applied last. The .wasm goes to a scratch path; nothing in the checkout
// is changed.
//   TREE_SITTER=<cli> node grammar-build.mjs <workdir> <out.wasm> [extra.patch]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const directory = join(repo, "grammars", "rust");
const manifest = JSON.parse(
  readFileSync(join(directory, "manifest.json"), "utf8"),
);
const [work, out, extra] = process.argv.slice(2);
if (!work || !out) {
  console.error("usage: node grammar-build.mjs <workdir> <out.wasm> [patch]");
  process.exit(2);
}
const treeSitter = process.env.TREE_SITTER ?? "tree-sitter";
const run = (command, args, options = {}) =>
  execFileSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 1 << 28,
    ...options,
  });
const sha256 = (path) =>
  createHash("sha256").update(readFileSync(path)).digest("hex");

console.log(`tree-sitter ${run(treeSitter, ["--version"]).trim()}`);
const source = join(work, "src");
rmSync(source, { recursive: true, force: true });
mkdirSync(source, { recursive: true });
run("git", ["init", "-q", source]);
run("git", [
  "-C",
  source,
  "-c",
  "core.hooksPath=/dev/null",
  "fetch",
  "-q",
  "--depth",
  "1",
  manifest.upstream.repository,
  manifest.upstream.commit,
]);
run("git", ["-C", source, "checkout", "-q", "FETCH_HEAD"]);
const patches = manifest.patches.map((p) => join(directory, p.file));
if (extra) patches.push(resolve(extra));
for (const patch of patches) {
  run("git", ["-C", source, "apply", "--whitespace=nowarn", patch]);
  console.log(`applied ${patch.split("/").at(-1)} ${sha256(patch)}`);
}
run(treeSitter, ["generate"], { cwd: source });
let testsPassed = true;
try {
  const tests = run(treeSitter, ["test"], { cwd: source });
  if (/failure/i.test(tests)) {
    testsPassed = false;
    console.log(tests);
  }
} catch (error) {
  testsPassed = false;
  console.log(`tree-sitter test failed:\n${error.stdout}${error.stderr}`);
}
console.log(
  `tree-sitter test: ${testsPassed ? "all corpus cases pass" : "FAILED"}`,
);
run(treeSitter, ["build", "--wasm", "-o", join(work, "out.wasm"), "."], {
  cwd: source,
});
copyFileSync(join(work, "out.wasm"), out);
console.log(
  `wrote ${out.split("/").at(-1)} sha256 ${sha256(out)}; manifest sha256 ${manifest.sha256}`,
);
process.exitCode = testsPassed ? 0 : 1;
