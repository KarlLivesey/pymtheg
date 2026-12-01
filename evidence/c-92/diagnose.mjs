// SPDX-License-Identifier: MIT
// Read a finished installed Drizzle attempt. Resolve test calls in memory.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import ts from "typescript";
import { storedReasons } from "../../scripts/sweep/coverage-refresh-data.mjs";
import { selectAttempt } from "../../scripts/sweep/coverage-refresh-export.mjs";

const [scratch, receipt] = process.argv.slice(2);
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const input = read(receipt);
const pin = read(new URL("../../sweep/repos-120.json", import.meta.url))
  .find(({ id }) => id === "drizzle-team/drizzle-orm");
const repo = input.repos.find(({ id }) => id === pin.id);
assert.equal(input.mode, "installed");
assert.equal(repo.commit, pin.commit);
assert.equal(repo.outcome, "finished");
assert.equal(repo.install.status, "installed");
const root = join(selectAttempt(scratch, repo), "checkout");
const testsConfig = join(root, "integration-tests/tsconfig.json");
const libraryConfig = join(root, "drizzle-orm/tsconfig.build.json");
const libraryPath = join(root, "drizzle-orm/src");
function config(file) {
  const read = ts.readConfigFile(file, ts.sys.readFile);
  assert.equal(read.error, undefined);
  const result = ts.parseJsonConfigFileContent(read.config, ts.sys, dirname(file), undefined, file);
  assert.deepEqual(result.errors, []);
  return result.options;
}
const testOptions = config(testsConfig);
const libraryOptions = config(libraryConfig);
const targets = [
  { file: "integration-tests/tests/singlestore/singlestore-common.ts", line: 199, callee: "singlestoreTable" },
  { file: "integration-tests/tests/seeder/pg.test.ts", line: 192, callee: "sql" },
  { file: "integration-tests/tests/relational/bettersqlite.test.ts", line: 5260, callee: "db.insert" },
  { file: "integration-tests/tests/relational/bettersqlite.test.ts", line: 5260, callee: "(expression).values" },
];

const trackedSources = execFileSync("git", ["ls-files", "-z", "drizzle-orm/src"], { cwd: root })
  .toString().split("\0").filter((file) => file.endsWith(".ts"));
const exports = new Map();
for (const source of trackedSources) {
  const stem = source.slice("drizzle-orm/src/".length, -3);
  const key = stem === "index" ? "drizzle-orm" : "drizzle-orm/" + stem.replace(/\/index$/, "");
  const choices = exports.get(key) ?? [];
  choices.push(source);
  exports.set(key, choices);
}
const aliases = Object.fromEntries([...exports].filter(([, paths]) => paths.length === 1)
  .map(([key, [path]]) => [key, [relative(dirname(testsConfig), join(root, path))]]));

const unresolvedCalls = {
  "external-package": { total: 0, integrationTests: 0 },
  "no-symbol": { total: 0, integrationTests: 0 },
};
const db = new DatabaseSync(join(root, ".pymtheg/rebuildable/graph.sqlite"), { readOnly: true });
try {
  const calls = db.prepare(`SELECT file, body FROM graph_links
    WHERE module='typescript' AND resolution='unresolved' AND kind='calls'`);
  for (const { file, body } of calls.iterate()) {
    const reason = storedReasons(JSON.parse(body).data ?? {})[0];
    if (!Object.hasOwn(unresolvedCalls, reason)) continue;
    unresolvedCalls[reason].total++;
    if (file.startsWith("integration-tests/tests/")) unresolvedCalls[reason].integrationTests++;
  }
} finally {
  db.close();
}

function calleeName(expression, source) {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) {
    return ts.isCallExpression(expression.expression)
      ? "(expression)." + expression.name.text
      : expression.getText(source);
  }
  return "";
}

function observe(target, program, checker) {
  const source = program.getSourceFile(join(root, target.file));
  assert.ok(source, target.file);
  const matches = [];
  function walk(node) {
    const expression = ts.isCallExpression(node) ? node.expression
      : ts.isTaggedTemplateExpression(node) ? node.tag : undefined;
    if (expression && calleeName(expression, source) === target.callee &&
      source.getLineAndCharacterOfPosition(expression.getStart(source)).line + 1 === target.line) {
      matches.push(expression);
    }
    ts.forEachChild(node, walk);
  }
  walk(source);
  assert.equal(matches.length, 1, JSON.stringify(target));
  const [expression] = matches;
  const at = ts.isPropertyAccessExpression(expression) ? expression.name : expression;
  let symbol = checker.getSymbolAtLocation(at);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  const declarations = (symbol?.declarations ?? []).map((declaration) => {
    const file = declaration.getSourceFile();
    const path = relative(root, file.fileName);
    if (isAbsolute(path) || path.startsWith(".." + sep)) return "[outside]";
    return path + ":" + (file.getLineAndCharacterOfPosition(declaration.getStart(file)).line + 1);
  });
  return { ...target, declarations: [...new Set(declarations)].sort() };
}

function check(useSourceAliases, useLibraryOwner) {
  const options = { ...testOptions, noEmit: true };
  if (useSourceAliases) options.paths = { ...options.paths, ...aliases };
  const host = ts.createCompilerHost(options);
  if (useLibraryOwner) {
    const testCache = ts.createModuleResolutionCache(dirname(testsConfig), (path) => path, options);
    const libraryCache = ts.createModuleResolutionCache(dirname(libraryConfig), (path) => path, libraryOptions);
    host.resolveModuleNames = (names, containingFile) => names.map((name) => {
      const isLibraryAlias = resolve(containingFile).startsWith(libraryPath + sep) && name.startsWith("~/");
      return ts.resolveModuleName(name, containingFile, isLibraryAlias ? libraryOptions : options,
        host, isLibraryAlias ? libraryCache : testCache).resolvedModule;
    });
  }
  const rootNames = [...new Set(targets.map(({ file }) => join(root, file)))];
  const program = ts.createProgram(rootNames, options, host);
  const checker = program.getTypeChecker();
  return targets.map((target) => observe(target, program, checker));
}

const pinned = check(false, false);
const sourceAliases = check(true, false);
const owningAliases = check(true, true);
const bound = (rows) => rows.map(({ declarations }) => declarations.some((path) => path.startsWith("drizzle-orm/src/")));
assert.deepEqual(bound(pinned), [false, false, false, false]);
assert.deepEqual(bound(sourceAliases), [true, true, false, false]);
assert.deepEqual(bound(owningAliases), [true, true, true, true]);

console.log(JSON.stringify({
  pin: repo.commit, node: process.version, compiler: ts.version, build: input.release.sha256,
  unresolvedCalls,
  exportCandidates: exports.size, uniqueSourceAliases: Object.keys(aliases).length,
  collidingExportKeys: [...exports].filter(([, paths]) => paths.length > 1).map(([key]) => key),
  pinned, sourceAliases, owningAliases,
}, null, 2));
