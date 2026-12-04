// SPDX-License-Identifier: MIT
// Usage: node audit-vite-withdrawals.mjs SOURCE_CHECKOUT INSTALLED_CHECKOUT TS_PACKAGE_ROOT
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const [bareRoot, installedRoot, toolRoot] = process.argv.slice(2).map((root) => resolve(root));
const ts = createRequire(join(toolRoot, "package.json"))("typescript");

function graph(root) {
  const url = pathToFileURL(join(root, ".pymtheg/rebuildable/graph.sqlite"));
  url.search = "mode=ro&immutable=1";
  return new DatabaseSync(url, { readOnly: true });
}

function site({ file, kind, range, targetName, origin }) {
  return JSON.stringify([file, kind, range.start, range.end, targetName, origin]);
}

function groupWithdrawals(bare, installed) {
  const earlier = new Map();
  for (const { body, symbol } of bare.prepare(`
    SELECT l.body, t.symbol FROM graph_links l JOIN graph_library_targets t ON t.link=l.id
    WHERE l.module='typescript' AND l.resolution='library' AND t.role='target'
      AND t.ecosystem='npm' AND t.unit='vite'`).iterate()) {
    const link = JSON.parse(body);
    if (!symbol && (link.kind !== "imports" || link.data?.reason)) continue;
    assert(!earlier.has(site(link)));
    earlier.set(site(link), symbol);
  }
  const groups = new Map();
  for (const { body, resolution } of installed.prepare(`
    SELECT body, resolution FROM graph_links
    WHERE module='typescript' AND resolution IN ('ambiguous', 'unresolved')`).iterate()) {
    const link = JSON.parse(body);
    if (!earlier.has(site(link))) continue;
    assert(!link.data?.mergedGlobal);
    const symbol = earlier.get(site(link));
    if (!groups.has(link.file)) groups.set(link.file, []);
    groups.get(link.file).push({ ...link, resolution, symbol });
  }
  return groups;
}

function count(container, key) {
  container[key] = (container[key] ?? 0) + 1;
}

function stableDeclaration(declaration) {
  const source = declaration.getSourceFile();
  const file = relative(installedRoot, source.fileName);
  assert(!file.startsWith("../") && !file.startsWith("/"));
  return {
    file: file.startsWith("node_modules/") ? file.slice(file.lastIndexOf("node_modules/")) : file,
    kind: ts.SyntaxKind[declaration.kind],
    line: source.getLineAndCharacterOfPosition(declaration.getStart(source)).line + 1,
  };
}

const configPath = join(installedRoot, "tsconfig.json");
const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
assert(!configFile.error);
const config = ts.parseJsonConfigFileContent(configFile.config, ts.sys, installedRoot);
const program = ts.createProgram(config.fileNames, config.options);
const checker = program.getTypeChecker();
const bare = graph(bareRoot);
const installed = graph(installedRoot);
const fileRow = installed.prepare("SELECT body FROM graph_files WHERE path=?");
const groups = {};
const outcomes = {};
const declarations = {};

for (const [file, links] of groupWithdrawals(bare, installed)) {
  const source = program.getSourceFile(join(installedRoot, file));
  if (source) assert.equal(source.text, JSON.parse(fileRow.get(file).body).text);
  const nodes = new Map();
  if (source) {
    const visit = (node) => {
      const renamedImport = ts.isImportSpecifier(node) && node.propertyName;
      if (ts.isIdentifier(node) || ts.isStringLiteral(node) || renamedImport) {
        const key = `${node.getStart(source)}:${node.end}`;
        assert(!nodes.has(key), key);
        nodes.set(key, renamedImport ? node.name : node);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  for (const { range, kind, resolution, symbol } of links) {
    const group = `${symbol ?? "module"}/${kind}/${resolution}`;
    count(groups, group);
    const node = nodes.get(`${range.start}:${range.end}`);
    const local = node && checker.getSymbolAtLocation(node);
    const target = local && (local.flags & ts.SymbolFlags.Alias) !== 0
      ? checker.getAliasedSymbol(local)
      : local;
    const list = (target?.getDeclarations() ?? []).map(stableDeclaration);
    if (!list.length) {
      count(outcomes, `${group}/${source ? "no symbol at graph range" : "file outside root program"}`);
      continue;
    }
    let alternatives = declarations[group];
    if (!alternatives) declarations[group] = alternatives = {};
    const key = JSON.stringify(list);
    count(alternatives, key);
  }
}

bare.close();
installed.close();
console.log(JSON.stringify({
  typescript: ts.version,
  project: "tsconfig.json",
  roots: config.fileNames.length,
  filesLoaded: program.getSourceFiles().length,
  optionDiagnostics: [...config.errors, ...program.getOptionsDiagnostics()].map((d) => ({
    code: d.code,
    message: ts.flattenDiagnosticMessageText(d.messageText, "\n").replaceAll(installedRoot, "<checkout>"),
  })),
  groups,
  unverified: outcomes,
  declarations: Object.fromEntries(Object.entries(declarations).map(([group, alternatives]) => [
    group,
    Object.entries(alternatives).map(([key, count]) => ({ count, declarations: JSON.parse(key) })),
  ])),
}, null, 2));
