// SPDX-License-Identifier: MIT
// Build step (after tsc): writes, for each language module, the SHA-256 of
// the sources that decide its results to the built output. The module's
// effective version carries a short form of it, so any change there
// re-analyses that module's files in existing stores
// (src/graph/languages/module-version.ts).
//
// A module's sources are its own tree (src/graph/languages/<id>/**, shipped
// data included), its grammar (grammars/<id>/*.wasm) and every source file
// its code can run: the runtime import closure of its tree and of the
// indexer, which captures and decodes each file, runs the module, and
// validates what it returns before the store writes it. The closure follows
// the compiled imports (static, re-exports, dynamic `import()`) and the files
// a module names by a URL relative to itself (worker scripts). Imports that
// exist only for types are erased by the compiler and add nothing. Code no
// module or indexer step imports (the store, commands, records, sync) is not
// part of any version. Pass --list to print each module's input files.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";

const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const slashes = (path) => path.split("\\").join("/");

/** Files under `dir` (recursively when asked) that pass `keep`, as sorted paths relative to the checkout. */
function files(dir, { recursive, keep = () => true }) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive, withFileTypes: true })
    .filter((file) => file.isFile() && keep(file.name))
    .map((file) => slashes(relative(".", join(file.parentPath, file.name))))
    .sort(byName);
}

const source = "src";
const built = "dist";
const languages = "src/graph/languages";
/** The indexer: every module's files reach the store through it. */
const indexer = "src/graph/indexer.ts";

/** A `new URL("<relative>", import.meta.url)` reference in compiled code. */
const relativeUrl = /new URL\(\s*(["'])(\.{1,2}\/[^"']*)\1\s*,\s*import\.meta\.url\s*\)/g;

/** The source files a source file's compiled code loads at run time. */
function runtimeImports(path) {
  const output = join(built, relative(source, path)).replace(/\.ts$/, ".js");
  if (!existsSync(output)) throw Error(`${path} has no compiled ${output}; run tsc first`);
  const text = readFileSync(output, "utf8");
  const specifiers = [
    ...ts.preProcessFile(text, true, true).importedFiles.map((file) => file.fileName),
    ...[...text.matchAll(relativeUrl)].map((match) => match[2]),
  ];
  const found = [];
  for (const specifier of specifiers) {
    // Package imports are versioned by the lock file, not by these sources;
    // a URL naming a directory (a module search root) loads no code itself.
    if (!specifier.startsWith(".") || !specifier.endsWith(".js")) continue;
    const target = slashes(relative(".", resolve(dirname(path), specifier))).replace(/\.js$/, ".ts");
    if (!existsSync(target)) throw Error(`${path} imports ${specifier}, which has no source ${target}`);
    found.push(target);
  }
  return found;
}

/** Every source file reachable from `roots` through runtime imports, roots included. */
function closure(roots) {
  const seen = new Set(roots);
  const pending = [...roots];
  while (pending.length) {
    for (const next of runtimeImports(pending.pop()))
      if (!seen.has(next)) {
        seen.add(next);
        pending.push(next);
      }
  }
  return seen;
}

const list = process.argv.includes("--list");
const hashes = {};
for (const entry of readdirSync(languages, { withFileTypes: true }).sort((a, b) => byName(a.name, b.name))) {
  if (!entry.isDirectory()) continue;
  const id = entry.name;
  const own = files(join(languages, id), { recursive: true });
  const ownSet = new Set(own);
  const reached = [...closure([...own.filter((path) => path.endsWith(".ts")), indexer])]
    .filter((path) => !ownSet.has(path))
    .sort(byName);
  const inputs = [
    ...own,
    ...reached,
    ...files(join("grammars", id), { recursive: false, keep: (name) => name.endsWith(".wasm") }),
  ];
  if (list) console.log(`${id}: ${reached.length} shared files\n  ${reached.join("\n  ")}`);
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
