// inner-trace.mjs BUILD ROOT [PATH...]
// Unscored compiler trace with the TypeScript package of BUILD. Builds one
// program over the script files under ROOT (or only the given PATHs), using
// the TypeScript module's inferred-project options (project.ts INFERRED
// after `forced`). Then:
//  1. lists every merged symbol named NAME (default Inner) reachable as a
//     global or as an export of a global, with its flags and declarations;
//  2. replays the warm-up queries in index.ts warmProgram (getTypeAtLocation
//     on variable and binding names, return types of function and method
//     declarations with bodies) in source-file order, and reports the first
//     query that throws, with its file, node and the compiler stack.
// With QUERY=sites, step 2 instead asks, at every property access, what
// extraction asks first: getSymbolAtLocation(name), then
// getTypeAtLocation(access), so a deferred warm-up can be compared.
import { createRequire } from "node:module";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
const [build, root, ...only] = process.argv.slice(2);
const name = process.env.NAME ?? "Inner";
const ts = createRequire(`${build}/package.json`)("typescript");
const source = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const walk = (dir) =>
  readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? walk(path) : source.test(path) ? [path] : [];
  });
const files = (only.length ? only.map((path) => join(root, path)) : walk(root)).sort();
const options = {
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  jsx: ts.JsxEmit.Preserve,
  allowJs: true,
  allowImportingTsExtensions: true,
  resolveJsonModule: false,
  noEmit: true,
  skipLibCheck: true,
  types: [],
  maxNodeModuleJsDepth: 0,
};
const program = ts.createProgram({ rootNames: files, options });
const checker = program.getTypeChecker();
const rel = (file) => relative(root, file);
const own = program.getSourceFiles().filter((file) => files.includes(file.fileName));
console.log(JSON.stringify({ roots: files.length, programFiles: program.getSourceFiles().length }));

const describe = (symbol) => ({
  name: symbol.name,
  flags: ts.Debug.formatSymbolFlags(symbol.flags),
  valueDeclaration: symbol.valueDeclaration && {
    file: rel(symbol.valueDeclaration.getSourceFile().fileName),
    kind: ts.SyntaxKind[symbol.valueDeclaration.kind],
    line: symbol.valueDeclaration.getSourceFile().getLineAndCharacterOfPosition(symbol.valueDeclaration.getStart()).line + 1,
  },
  declarations: (symbol.declarations ?? []).map((declaration) => ({
    file: rel(declaration.getSourceFile().fileName),
    kind: ts.SyntaxKind[declaration.kind],
    line: declaration.getSourceFile().getLineAndCharacterOfPosition(declaration.getStart()).line + 1,
  })),
});
// Globals: every script's top-level names share one table.
const globals = new Map();
for (const file of own)
  if (!ts.isExternalModule(file) && file.locals)
    for (const [key] of file.locals) globals.set(key, true);
const found = [];
for (const key of globals.keys()) {
  const symbol = checker.resolveName(key, undefined, ts.SymbolFlags.All, false);
  if (!symbol) continue;
  const merged = checker.getMergedSymbol ? checker.getMergedSymbol(symbol) : symbol;
  if (key === name) found.push({ path: [key], ...describe(merged) });
  for (const table of [merged.exports, merged.members])
    table?.forEach((member, memberName) => {
      if (memberName === name) found.push({ path: [key, memberName], ...describe(member) });
    });
}
console.log(JSON.stringify({ symbolsNamed: name, found }, null, 1));

let queries = 0;
let sitePhase;
for (const file of own) {
  let failure;
  const warm = (node) => {
    if (failure) return;
    try {
      if (process.env.QUERY === "sites") {
        if (ts.isPropertyAccessExpression(node)) {
          queries++;
          sitePhase = "getSymbolAtLocation(name)";
          checker.getSymbolAtLocation(node.name);
          sitePhase = "getTypeAtLocation(access)";
          checker.getTypeAtLocation(node);
        }
      } else if (ts.isVariableDeclaration(node) || ts.isBindingElement(node)) {
        queries++;
        checker.getTypeAtLocation(node.name);
      } else if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && node.body) {
        queries++;
        const signature = checker.getSignatureFromDeclaration(node);
        if (signature) checker.getReturnTypeOfSignature(signature);
      }
    } catch (error) {
      const { line, character } = file.getLineAndCharacterOfPosition(node.getStart());
      failure = {
        file: rel(file.fileName),
        query: process.env.QUERY === "sites" ? sitePhase : ts.isVariableDeclaration(node) || ts.isBindingElement(node) ? "getTypeAtLocation(name)" : "getReturnTypeOfSignature",
        node: ts.SyntaxKind[node.kind],
        text: node.getText().slice(0, 160),
        line: line + 1,
        column: character + 1,
        queriesBefore: queries - 1,
        message: String(error?.message ?? error).slice(0, 400),
        stack: String(error?.stack ?? "").split("\n").slice(1, 14).map((frame) => frame.trim().replace(/\/\S*\/node_modules\//, "")),
      };
      return;
    }
    ts.forEachChild(node, warm);
  };
  warm(file);
  if (failure) {
    console.log(JSON.stringify({ firstThrow: failure }, null, 1));
    process.exit(0);
  }
}
console.log(JSON.stringify({ firstThrow: null, queries }));
