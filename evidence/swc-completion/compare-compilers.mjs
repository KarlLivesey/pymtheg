// compare-compilers.mjs TS_PACKAGE_DIR ROOT DECLARER... -- CONSUMER...
// Unscored. With the TypeScript package installed at TS_PACKAGE_DIR (its
// JS API), builds one fresh program per CONSUMER over the DECLARERs and that
// consumer, with the TypeScript module's inferred-project options. For each
// consumer it reports the merged export Outer.Inner (flags, value
// declaration kind and declaration kinds) and, at every `Outer.Inner`
// property access, what extraction asks first: the symbol at the name (with
// its declarations) and the type of the access. A throw is reported with its
// message. One JSON object per consumer, so the same query can be compared
// across compiler versions. Roots are sorted by path, as the inventory
// orders them; ORDER=reversed reverses them to show order dependence.
// Semantic diagnostics (a full check) are read last.
import { createRequire } from "node:module";
import { join, relative } from "node:path";
const [tsDir, root, ...rest] = process.argv.slice(2);
const split = rest.indexOf("--");
const declarers = rest.slice(0, split);
const consumers = rest.slice(split + 1);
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
const place = (node) => {
  const file = node.getSourceFile();
  return `${relative(root, file.fileName)}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}:${ts.SyntaxKind[node.kind]}`;
};
const attempt = (run) => {
  try {
    return run();
  } catch (error) {
    return { threw: String(error?.message ?? error).slice(0, 120) };
  }
};
for (const consumer of consumers) {
  const roots = [...declarers, consumer].sort().map((path) => join(root, path));
  if (process.env.ORDER === "reversed") roots.reverse();
  const program = ts.createProgram({ rootNames: roots, options });
  const checker = program.getTypeChecker();
  const report = {
    typescript: ts.version,
    consumer,
    roots: roots.map((path) => relative(root, path)),
    sites: [],
  };
  const outer = checker.resolveName("Outer", undefined, ts.SymbolFlags.All, false);
  const inner = outer && checker.getMergedSymbol(outer).exports?.get("Inner");
  report.mergedExport = inner && {
    flags: ts.SymbolFlags[inner.flags] ?? inner.flags,
    property: !!(inner.flags & ts.SymbolFlags.Property),
    valueModule: !!(inner.flags & ts.SymbolFlags.ValueModule),
    valueDeclaration: inner.valueDeclaration && place(inner.valueDeclaration),
    declarations: (inner.declarations ?? []).map(place),
  };
  const source = program.getSourceFile(join(root, consumer));
  const visit = (node) => {
    if (
      ts.isPropertyAccessExpression(node) &&
      node.name.text === "Inner" &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "Outer"
    ) {
      // Extraction's order: the symbol first, then the type.
      const symbol = attempt(() => checker.getSymbolAtLocation(node.name));
      const site = { at: place(node) };
      site.symbol = symbol?.threw
        ? symbol
        : symbol && { name: symbol.name, declarations: (symbol.declarations ?? []).map(place) };
      if (!symbol?.threw)
        site.type = attempt(() => checker.typeToString(checker.getTypeAtLocation(node)));
      report.sites.push(site);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  report.diagnostics = attempt(() =>
    program
      .getSemanticDiagnostics()
      .filter((item) => item.file)
      .map((item) => `${relative(root, item.file.fileName)}:TS${item.code}`),
  );
  console.log(JSON.stringify(report));
}
