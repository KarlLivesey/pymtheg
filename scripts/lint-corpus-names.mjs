// SPDX-License-Identifier: MIT
// No hard coding (AGENTS.md): resolution and analysis code must not name a
// project, crate, package or module from the sweep corpora. Fails when a
// string literal in src/graph/ (tests excluded) is, or has a path part that
// is, the name of a pinned repository or its owner. Import specifiers are
// Pymtheg's own dependencies, and `new URL("…", import.meta.url)` names one of
// its own files: both are skipped. Run by `npm run lint`.
// Usage: node scripts/lint-corpus-names.mjs [files...]
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

/** Language and toolchain names that are also corpus names, each with why. */
const ALLOWED = new Map([
  ["core", "Rust's core crate, part of the sysroot like std and alloc"],
  ["typescript", "the TypeScript compiler package and this module's id"],
  ["rust-lang", "Cargo's crates.io source id and rust-analyzer's sysroot URLs"],
  ["git", "Cargo's git sources and Git's own files (.git/config)"],
  ["arrow", "the JavaScript arrow-function syntax kind"],
]);

/** Corpus names: each pinned repository's name and owner, lower-cased, with affix-free variants. */
function corpusNames() {
  const names = new Set();
  for (const file of ["sweep/repos.json", "sweep/repos-120.json"]) {
    const data = JSON.parse(readFileSync(join(root, file), "utf8"));
    for (const { id } of Array.isArray(data) ? data : data.repos)
      for (const part of id.toLowerCase().split("/")) {
        names.add(part);
        // The crate or package a repository publishes (`tokio-rs` -> `tokio`).
        names.add(part.replace(/^go-|(?:-rs|-rust|-go|\.js|-js)$/, ""));
      }
  }
  for (const name of ALLOWED.keys()) names.delete(name);
  return names;
}

function sources(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")
      ? [path]
      : [];
  });
}

/** String literals outside comments, import specifiers and URLs of own files,
 * with their line. */
function literals(text) {
  const found = [];
  const pattern =
    /\/\/[^\n]*|\/\*[\s\S]*?\*\/|(?<quote>["'`])(?<body>(?:\\.|(?!\k<quote>)[^\\\n])*)\k<quote>/g;
  for (const match of text.matchAll(pattern)) {
    if (!match.groups?.quote) continue;
    const before = text.slice(Math.max(0, match.index - 24), match.index);
    if (/(?:\bfrom|\bimport\s*\(?)\s*$/.test(before)) continue;
    const after = text.slice(match.index + match[0].length);
    if (
      /\bnew URL\(\s*$/.test(before) &&
      /^\.\.?\//.test(match.groups.body) &&
      /^\s*,\s*import\.meta\.url,?\s*\)/.test(after)
    )
      continue;
    const line = text.slice(0, match.index).split("\n").length;
    found.push({ value: match.groups.body, line });
  }
  return found;
}

const names = corpusNames();
const files =
  process.argv.length > 2
    ? process.argv.slice(2)
    : sources(join(root, "src/graph"));
const problems = [];
for (const file of files) {
  for (const { value, line } of literals(readFileSync(file, "utf8"))) {
    const parts = value.toLowerCase().split(/[/@:]+/);
    const hit = parts.find((part) => names.has(part));
    if (hit)
      problems.push(
        `${relative(root, file)}:${line}: "${value}" names the corpus project "${hit}"`,
      );
  }
}
for (const problem of problems) console.error(problem);
if (problems.length) {
  console.error(
    `${problems.length} corpus name(s) in resolution or analysis code (no hard coding, AGENTS.md).`,
  );
  process.exit(1);
}
