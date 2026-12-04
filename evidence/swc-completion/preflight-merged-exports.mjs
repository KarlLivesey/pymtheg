// preflight-merged-exports.mjs TS_PACKAGE_DIR ROOT PATH...
// Unscored, diagnosis only: no production wiring. Builds one program over
// the PATHs (sorted, as the inventory orders them) with the TypeScript
// module's inferred-project options and creates its checker, which merges
// script globals (C-13's common script scope). Before any type query, it
// walks every global and, transitively, every export table of the global
// value symbols. It flags each symbol that meets the condition under which
// getTypeOfSymbol reaches the unhandled-declaration assertion in
// getTypeOfVariableOrParameterOrPropertyWorker:
//   flags include Variable or Property (the branch getTypeOfSymbol takes), and
//   valueDeclaration is a ModuleDeclaration (no branch of the worker handles it).
// The walk reads only symbol flags, declaration kinds and symbol tables,
// which binding and the global merge have already fixed. It asks no type
// question, so the checker's state is the same afterwards. For each flagged
// symbol it prints the declaring files by side: the namespace side
// (ModuleDeclaration) and the property side (the assignment and variable-like
// declarations that give it Property or Variable). Other declarations, such
// as interfaces, belong to neither side. With OUT=file, the result is also
// written there as JSON.
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
const [tsDir, root, ...paths] = process.argv.slice(2);
const ts = createRequire(join(tsDir, "package.json"))("typescript");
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
const roots = [...paths].sort().map((path) => join(root, path));
if (process.env.ORDER === "reversed") roots.reverse();
const program = ts.createProgram({ rootNames: roots, options });
const started = process.hrtime.bigint();
const checker = program.getTypeChecker();
const checkerMs = Number(process.hrtime.bigint() - started) / 1e6;
const fileOf = (node) => relative(root, node.getSourceFile().fileName);

const propertyKinds = new Set(
  [
    "PropertyAccessExpression",
    "ElementAccessExpression",
    "Identifier",
    "BinaryExpression",
    "PropertyDeclaration",
    "PropertySignature",
    "PropertyAssignment",
    "ShorthandPropertyAssignment",
    "VariableDeclaration",
    "BindingElement",
    "Parameter",
  ].map((name) => ts.SyntaxKind[name]),
);
const poisoned = (symbol) =>
  !!(symbol.flags & (ts.SymbolFlags.Variable | ts.SymbolFlags.Property)) &&
  symbol.valueDeclaration?.kind === ts.SyntaxKind.ModuleDeclaration;

const walkStarted = process.hrtime.bigint();
const flagged = [];
const seen = new Set();
let visited = 0;
const walk = (symbol, path) => {
  if (seen.has(symbol)) return;
  seen.add(symbol);
  visited++;
  if (poisoned(symbol)) {
    const declarations = symbol.declarations ?? [];
    const namespaceSide = new Set();
    const propertySide = new Set();
    const other = new Set();
    for (const declaration of declarations)
      (ts.isModuleDeclaration(declaration)
        ? namespaceSide
        : propertyKinds.has(declaration.kind)
          ? propertySide
          : other
      ).add(fileOf(declaration));
    flagged.push({
      path: path.join("."),
      valueDeclaration: `${fileOf(symbol.valueDeclaration)}:ModuleDeclaration`,
      namespaceSide: [...namespaceSide].sort(),
      propertySide: [...propertySide].sort(),
      otherDeclarations: [...other].sort(),
      crossFile: [...propertySide].some((file) => !namespaceSide.has(file)),
    });
  }
  // Only value containers carry exports a property access can reach.
  if (symbol.flags & (ts.SymbolFlags.Module | ts.SymbolFlags.Class | ts.SymbolFlags.Function | ts.SymbolFlags.Variable | ts.SymbolFlags.Property | ts.SymbolFlags.Enum))
    symbol.exports?.forEach((member, name) => walk(member, [...path, String(name)]));
};
// Script globals: every non-module root file's top-level names.
const globalNames = new Set();
for (const file of program.getSourceFiles())
  if (roots.includes(file.fileName) && !ts.isExternalModule(file))
    file.locals?.forEach((_, name) => globalNames.add(name));
for (const name of [...globalNames].sort()) {
  const symbol = checker.resolveName(name, undefined, ts.SymbolFlags.All, false);
  if (symbol) walk(checker.getMergedSymbol(symbol), [name]);
}
const walkMs = Number(process.hrtime.bigint() - walkStarted) / 1e6;
const result = {
  typescript: ts.version,
  order: process.env.ORDER ?? "sorted",
  roots: roots.length,
  globalNames: globalNames.size,
  symbolsVisited: visited,
  checkerMs: Math.round(checkerMs),
  walkMs: Math.round(walkMs),
  flagged,
};
console.log(JSON.stringify(result, null, 1));
if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(result));
