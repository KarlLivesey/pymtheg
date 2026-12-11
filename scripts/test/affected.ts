// SPDX-License-Identifier: MIT
// The test files that cover a change: those whose import closure reaches a
// changed file. Read from the sources, no build needed.
//
//   node scripts/test/affected.ts [--base <ref>] [--run] [path ...]
//
// With no paths, the change is `git diff --name-only <base>...HEAD` plus the
// working tree (base: origin/main). --run runs the selected files with the
// test runner; otherwise their paths are printed, one per line.
//
// A module depends on what it imports (static or dynamic), on files it names
// by `new URL("./x.js", import.meta.url)` (a URL ending in `/` names every
// module under that folder), and, for a test, on `dist/` paths it names: a
// built file stands for its source in `src/`. A test also depends on the
// fixture folders and repository files (docs/, examples/, sweep/) it names.
// Over-selection is acceptable; missing a test is not, so a change to the
// dependencies, the compiler configuration or the grammars selects every
// test. Other files (notes, evidence) select only the tests that name them.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";
import { parseArgs } from "node:util";

const ROOT = process.cwd();
const SOURCE = /\.(ts|tsx|mjs|js)$/;

function walk(directory: string, out: string[] = []): string[] {
  if (!existsSync(directory)) return out;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules" && entry.name !== "fixtures")
        walk(path, out);
    } else if (SOURCE.test(entry.name)) out.push(relative(ROOT, path));
  }
  return out;
}

/** A built path (`dist/x/y.js`) or a source path, as the file it stands for. */
function sourceOf(path: string): string {
  if (path.startsWith("dist/")) {
    const stem = path.slice(5).replace(/\.(js|d\.ts)$/, "");
    for (const ext of [".ts", ".tsx"])
      if (existsSync(join(ROOT, "src", stem + ext))) return `src/${stem}${ext}`;
    return `src/${stem}`;
  }
  if (path.startsWith("src/") && path.endsWith(".js")) {
    const ts = path.replace(/\.js$/, ".ts");
    if (existsSync(join(ROOT, ts))) return ts;
  }
  return path;
}

const SPECIFIERS = [
  /\bfrom\s+["']([^"']+)["']/g,
  /\bimport\s*\(\s*["'`]([^"'`$]+)["'`]/g,
  /\bimport\s+["']([^"']+)["']/g,
  /new URL\(\s*["'`]([^"'`$]*)["'`]\s*,\s*import\.meta\.url/g,
];

/** The files and folders (ending in `/`) one module depends on. */
function dependencies(file: string, text: string): Set<string> {
  const found = new Set<string>();
  const add = (path: string) => found.add(path);
  for (const pattern of SPECIFIERS)
    for (const [, spec] of text.matchAll(pattern) as Iterable<
      [string, string]
    >) {
      if (!spec.startsWith(".")) continue;
      const target = normalize(join(dirname(file), spec));
      add(
        spec.endsWith("/")
          ? `${target.replace(/\/+$/, "")}/`
          : sourceOf(target),
      );
    }
  if (!file.startsWith("src/"))
    for (const [, path] of text.matchAll(
      /\bdist\/([\w./-]+\.js)\b/g,
    ) as Iterable<[string, string]>)
      add(sourceOf(`dist/${path}`));
  if (file.startsWith("test/")) {
    for (const [, dir] of text.matchAll(/\bfixtures\/([\w.-]+)/g) as Iterable<
      [string, string]
    >)
      add(`test/fixtures/${dir}/`);
    for (const [path] of text.matchAll(/\b(?:docs|examples|sweep)\/[\w./-]+/g))
      add(path);
  }
  return found;
}

const files = [...walk("src"), ...walk("test"), ...walk("scripts")];
const graph = new Map(
  files.map((file) => [
    file,
    dependencies(file, readFileSync(join(ROOT, file), "utf8")),
  ]),
);

/** Changes that can affect any test: dependencies, compiler and grammars. */
const EVERYTHING = /^(package(-lock)?\.json|tsconfig[\w.-]*\.json|grammars\/)/;
const isTest = (file: string) => /^test\/[^/]+\.test\.mjs$/.test(file);

/** Who depends on each file, with folder dependencies expanded. */
const dependents = new Map<string, Set<string>>();
const prefixes: [string, string][] = []; // [folder, dependent] for folders that hold no module
for (const [file, deps] of graph)
  for (const dep of deps) {
    const targets = dep.endsWith("/")
      ? files.filter((f) => f.startsWith(dep))
      : [dep];
    if (dep.endsWith("/")) prefixes.push([dep, file]);
    for (const target of targets) {
      if (!dependents.has(target)) dependents.set(target, new Set());
      dependents.get(target)!.add(file);
    }
  }

export function affectedTests(changed: string[]): string[] {
  if (changed.some((path) => EVERYTHING.test(path)))
    return files.filter(isTest);
  const reached = new Set(changed);
  for (const [folder, file] of prefixes)
    if (changed.some((path) => path.startsWith(folder))) reached.add(file);
  const queue = [...reached];
  while (queue.length)
    for (const next of dependents.get(queue.pop()!) ?? [])
      if (!reached.has(next)) {
        reached.add(next);
        queue.push(next);
      }
  return files.filter((file) => isTest(file) && reached.has(file));
}

if (process.argv[1] && process.argv[1].endsWith("affected.ts")) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      base: { type: "string", default: "origin/main" },
      run: { type: "boolean", default: false },
    },
  });
  const git = (...args: string[]) =>
    execFileSync("git", args, { encoding: "utf8" }).split("\n").filter(Boolean);
  const changed = positionals.length
    ? positionals.map((path) => normalize(path))
    : [
        ...new Set([
          ...git("diff", "--name-only", `${values.base}...HEAD`),
          ...git("diff", "--name-only", "HEAD"),
          ...git("ls-files", "--others", "--exclude-standard"),
        ]),
      ];
  const tests = affectedTests(changed);
  if (!values.run) console.log(tests.join("\n"));
  else if (tests.length) {
    const { status } = spawnSync(
      process.execPath,
      [
        "--import",
        "./test/isolated-config.ts",
        "--test",
        "--test-concurrency=24",
        ...tests,
      ],
      { stdio: "inherit" },
    );
    process.exitCode = status ?? 1;
  }
}
