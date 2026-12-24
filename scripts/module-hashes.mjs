// SPDX-License-Identifier: MIT
// Build step (after tsc): writes, for each language module, the SHA-256 of
// the sources that decide its results to the built output. The module's
// effective version carries a short form of it, so any change there
// re-analyses that module's files in existing stores
// (src/graph/languages/module-version.ts).
//
// A module's sources are the code of its own tree (src/graph/languages/<id>/**),
// the files it ships beside that code (`shipped`), every source file its
// code can run and the installed version of every package that code imports.
// "Can run" is the runtime import closure of its tree and of the shared code
// that turns its output into stored rows (`roots` below). The closure follows
// the compiled imports (static, re-exports, dynamic `import()`) and the files
// a module names by a URL relative to itself (worker scripts). Imports that
// exist only for types are erased by the compiler and add nothing. Code none
// of them imports (the store's reads and bookkeeping, commands, the
// completion record, sync) is not part of any version. Pass --list to print
// each module's inputs.
//
// Facts a module keeps between runs can have a version of their own (`kept`),
// so that they outlast changes to the rest of the module.
//
// It also records the SHA-256 of each shipped file (own-files.json), which
// src/graph/own-files.ts checks at run time, and fails when one is missing or
// is not the file its manifest records. The TypeScript compiler's library
// files are among them, under the version they are of: a user may have put
// another in its place. The compiler itself is only named, as Yarn patches it.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { basename, dirname, join, relative, resolve } from "node:path";
import ts from "typescript";

const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const slashes = (path) => path.split("\\").join("/");

/** The TypeScript files under `dir`, as sorted paths relative to the checkout. */
const sources = (dir) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((file) => file.isFile() && file.name.endsWith(".ts"))
    .map((file) => slashes(relative(".", join(file.parentPath, file.name))))
    .sort(byName);

const source = "src";
const built = "dist";
const languages = "src/graph/languages";
/** The shared code between a module and its stored rows. */
const roots = [
  // Captures and decodes each file, runs the module and validates and
  // identifies what it returns.
  "src/graph/indexer.ts",
  // The options a command gives the indexer that can change results.
  "src/graph/index-options.ts",
  // Writes the file, symbol, link and target rows.
  "src/graph/store-link-writes.ts",
];

/** What each language needs at run time beside its code; package.json ships it. */
const shipped = {
  go: [
    "readers/go/go-reader.wasm",
    "src/graph/languages/go/stdlib/table.txt.gz",
    "src/graph/languages/go/toolchain/golinks.go",
  ],
  rust: [
    "grammars/rust/tree-sitter-rust.wasm",
    "src/graph/languages/rust/std/macros.txt",
    "src/graph/languages/rust/std/table.txt.gz",
  ],
};

/** Kept facts of a module with a version of their own: the code that makes and
 * keeps them. Its closure, packages and the module's shipped files are hashed. */
const kept = {
  "rust-dependency-facts": { module: "rust", root: "src/graph/languages/rust/dependency-cache.ts" },
};

const compiler = "node_modules/typescript/lib";
const libraries = readdirSync(compiler)
  .filter((name) => /^lib\.([\w.]+\.)?d\.ts$/.test(name))
  .sort(byName)
  .map((name) => `${compiler}/${name}`);
const versioned = `node_modules/typescript@${ts.version}/lib/`;

const sha256 = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

/** Why a shipped file cannot be recorded, if so. */
function shippedProblem(path) {
  if (!existsSync(path)) return `${path} is missing`;
  if (!path.endsWith(".wasm")) return undefined;
  const manifest = join(dirname(path), "manifest.json");
  return JSON.parse(readFileSync(manifest, "utf8")).sha256 === sha256(path)
    ? undefined
    : `${path} is not the file ${slashes(manifest)} records`;
}
const problems = Object.values(shipped).flat().map(shippedProblem).filter(Boolean);
if (problems.length) throw Error(`Files to ship: ${problems.join("; ")}`);

/** A `new URL("<relative>", import.meta.url)` reference in compiled code. */
const relativeUrl = /new URL\(\s*(["'])(\.{1,2}\/[^"']*)\1\s*,\s*import\.meta\.url\s*\)/g;

/** A bare import's package name (`name/sub` → `name`, `@scope/name/sub` → `@scope/name`). */
const packageOf = (specifier) =>
  specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");

/** The source files and packages a source file's compiled code loads at run time. */
function runtimeImports(path) {
  const output = join(built, relative(source, path)).replace(/\.ts$/, ".js");
  if (!existsSync(output)) throw Error(`${path} has no compiled ${output}; run tsc first`);
  const text = readFileSync(output, "utf8");
  const specifiers = [
    ...ts.preProcessFile(text, true, true).importedFiles.map((file) => file.fileName),
    ...[...text.matchAll(relativeUrl)].map((match) => match[2]),
  ];
  const found = { files: [], packages: [] };
  for (const specifier of specifiers) {
    if (isBuiltin(specifier)) continue;
    if (!specifier.startsWith(".")) {
      found.packages.push(packageOf(specifier));
      continue;
    }
    // A URL naming a directory (a module search root) loads no code itself.
    if (!specifier.endsWith(".js")) continue;
    const target = slashes(relative(".", resolve(dirname(path), specifier))).replace(/\.js$/, ".ts");
    if (!existsSync(target)) throw Error(`${path} imports ${specifier}, which has no source ${target}`);
    found.files.push(target);
  }
  return found;
}

/** A package's installed version (the dependencies are pinned exactly). */
function installedVersion(name) {
  const manifest = join("node_modules", name, "package.json");
  if (!existsSync(manifest)) throw Error(`${name} is imported but not installed`);
  return JSON.parse(readFileSync(manifest, "utf8")).version;
}

/** Every source file reachable from `roots` through runtime imports (roots included), and the packages they import. */
function closure(roots) {
  const seen = new Set(roots);
  const packages = new Set();
  const pending = [...roots];
  while (pending.length) {
    const found = runtimeImports(pending.pop());
    for (const name of found.packages) packages.add(name);
    for (const next of found.files)
      if (!seen.has(next)) {
        seen.add(next);
        pending.push(next);
      }
  }
  return { files: seen, packages };
}

const installed = (packages) => [...packages].sort(byName).map((name) => `${name}@${installedVersion(name)}`);

/** The SHA-256 of files and package versions. */
function hashOf(paths, packages) {
  const hash = createHash("sha256");
  for (const path of paths) {
    const bytes = readFileSync(path);
    // Length-prefixed (path, bytes) pairs, so no two file lists hash alike.
    hash.update(`${Buffer.byteLength(path)}:${path}:${bytes.length}:`);
    hash.update(bytes);
  }
  for (const pkg of packages) hash.update(`package:${Buffer.byteLength(pkg)}:${pkg}:`);
  return hash.digest("hex");
}

const list = process.argv.includes("--list");
const hashes = {};
const ownFiles = {};
for (const entry of readdirSync(languages, { withFileTypes: true }).sort((a, b) => byName(a.name, b.name))) {
  if (!entry.isDirectory()) continue;
  const id = entry.name;
  const own = sources(join(languages, id));
  const ownSet = new Set(own);
  const reached = closure([...own, ...roots]);
  const shared = [...reached.files].filter((path) => !ownSet.has(path)).sort(byName);
  const packages = installed(reached.packages);
  const beside = shipped[id] ?? [];
  ownFiles[id] = Object.fromEntries(beside.map((path) => [path, sha256(path)]));
  if (id === "typescript") {
    for (const path of libraries) ownFiles[id][versioned + basename(path)] = sha256(path);
    ownFiles[id][`${compiler}/typescript.js`] = null;
  }
  if (list)
    console.log(`${id}: ${shared.length} shared files, packages ${packages.join(" ")}\n  ${shared.join("\n  ")}`);
  hashes[id] = hashOf([...own, ...shared, ...beside], packages);
}
for (const [id, { module, root }] of Object.entries(kept)) {
  const reached = closure([root]);
  const files = [...reached.files].sort(byName);
  const packages = installed(reached.packages);
  if (list) console.log(`${id}: ${files.length} files, packages ${packages.join(" ")}\n  ${files.join("\n  ")}`);
  hashes[id] = hashOf([...files, ...shipped[module]], packages);
}
mkdirSync("dist/graph/languages", { recursive: true });
writeFileSync("dist/graph/languages/source-hashes.json", `${JSON.stringify(hashes, null, 2)}\n`);
writeFileSync("dist/graph/languages/own-files.json", `${JSON.stringify(ownFiles, null, 2)}\n`);
