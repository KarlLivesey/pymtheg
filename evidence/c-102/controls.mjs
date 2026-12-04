import assert from "node:assert/strict";
import defaultTs from "typescript";
import { pathToFileURL } from "node:url";
const ts = process.argv[3]
  ? (await import(pathToFileURL(process.argv[3]))).default
  : defaultTs;
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  symlinkSync,
  readFileSync,
} from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
const scratch = process.argv[2],
  base = mkdtempSync(join(scratch, "controls-" + ts.version + "-"));
mkdirSync(base, { recursive: true });
const map = (paths) => {
  const result = {};
  for (const p of paths) {
    const stem = p.replace(/^src\//, "").replace(/\.ts$/, ""),
      key = stem === "index" ? "." : "./" + stem.replace(/\/index$/, "");
    (result[key] ??= []).push(p);
  }
  return result;
};
const collision = map(["src/index.ts", "src/foo.ts", "src/foo/index.ts"]);
assert.equal(collision["./foo"].length, 2);
assert.equal(collision["."][0], "src/index.ts");
const safe = map(["src/index.ts", "src/foo/bar.ts", "src/foo/index.ts"]);
assert.deepEqual(safe["./foo"], ["src/foo/index.ts"]);
assert.deepEqual(safe["./foo/bar"], ["src/foo/bar.ts"]);
const resolver = [];
for (const mode of [
  "dangling-fallthrough",
  "wrong-name-child",
  "same-name-child",
  "opaque-child",
  "file-child",
]) {
  const root = join(base, mode);
  mkdirSync(join(root, "workspace"), { recursive: true });
  mkdirSync(join(root, "node_modules"), { recursive: true });
  mkdirSync(join(root, "child/node_modules"), { recursive: true });
  writeFileSync(join(root, "workspace/package.json"), '{"name":"drizzle-orm"}');
  symlinkSync(
    "../workspace/dist",
    join(root, "node_modules/drizzle-orm"),
    "dir",
  );
  if (mode === "dangling-fallthrough")
    symlinkSync(
      "../missing",
      join(root, "child/node_modules/drizzle-orm"),
      "dir",
    );
  else if (mode === "file-child")
    writeFileSync(
      join(root, "child/node_modules/drizzle-orm.js"),
      "module.exports = {};",
    );
  else {
    const child = join(root, "child/node_modules/drizzle-orm");
    mkdirSync(child);
    writeFileSync(
      join(child, "package.json"),
      mode === "opaque-child"
        ? "{"
        : JSON.stringify({
            name:
              mode === "wrong-name-child"
                ? "different-provider"
                : "drizzle-orm",
            main: "index.js",
          }),
    );
    writeFileSync(join(child, "index.js"), "module.exports = {};");
  }
  let selected, error;
  try {
    selected = createRequire(join(root, "child/use.cjs"))
      .resolve("drizzle-orm")
      .slice(root.length + 1);
  } catch (e) {
    error = e.code;
  }
  if (mode === "dangling-fallthrough") assert.equal(error, "MODULE_NOT_FOUND");
  else if (mode === "opaque-child")
    assert.equal(error, "ERR_INVALID_PACKAGE_CONFIG");
  else assert.ok(selected.startsWith("child/node_modules/"));
  resolver.push({
    mode,
    selected,
    error,
    sourceFacadeEligibleUnderHypothesis: mode === "dangling-fallthrough",
  });
}
const source =
  "/** @internal */ export function hidden() { return 1; }\nexport function visible() { return 1; }\nexport class Box {\n /** @internal */\n hidden() {}\n visible() {}\n}\nexport function overload(value: string): string;\nexport function overload(value: number): number;\n/** @internal */\nexport function overload(value: string | number) { return value; }\n";
const sf = ts.createSourceFile(
  "/src/a.ts",
  source,
  ts.ScriptTarget.Latest,
  true,
);
let declarations = "";
const host = {
  getSourceFile: (p) => (p === "/src/a.ts" ? sf : undefined),
  getDefaultLibFileName: () => "/lib.d.ts",
  writeFile: (p, t) => {
    if (p.endsWith(".d.ts")) declarations = t;
  },
  getCurrentDirectory: () => "/",
  getDirectories: () => [],
  fileExists: (p) => p === "/src/a.ts",
  readFile: (p) => (p === "/src/a.ts" ? source : undefined),
  getCanonicalFileName: (p) => p,
  useCaseSensitiveFileNames: () => true,
  getNewLine: () => "\n",
};
const program = ts.createProgram({
  rootNames: ["/src/a.ts"],
  options: {
    noLib: true,
    declaration: true,
    emitDeclarationOnly: true,
    stripInternal: true,
    target: ts.ScriptTarget.ESNext,
  },
  host,
});
const emit = program.emit();
assert.equal(emit.emitSkipped, false);
assert.ok(declarations.includes("visible"));
assert.ok(!declarations.includes("hidden"));
const runtime = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    stripInternal: true,
  },
}).outputText;
assert.ok(runtime.includes("hidden"));
const survivingOverloads = (declarations.match(/function overload\(/g) ?? [])
  .length;
assert.equal(survivingOverloads, 2);
const scopeText =
  'import {sql} from "drizzle-orm"; import {sql as other} from "other-package"; function f(sql: () => void) { sql(); } sql(); other();';
const scopeSource = ts.createSourceFile(
    "/scope.ts",
    scopeText,
    ts.ScriptTarget.Latest,
    true,
  ),
  scopeHost = {
    ...host,
    getSourceFile: (p) => (p === "/scope.ts" ? scopeSource : undefined),
    fileExists: (p) => p === "/scope.ts",
    readFile: (p) => (p === "/scope.ts" ? scopeText : undefined),
  };
const scopeProgram = ts.createProgram({
    rootNames: ["/scope.ts"],
    options: { noLib: true, noResolve: true, target: ts.ScriptTarget.ESNext },
    host: scopeHost,
  }),
  scopeChecker = scopeProgram.getTypeChecker(),
  scope = [];
function scopeVisit(n) {
  if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
    const symbol = scopeChecker.getSymbolAtLocation(n.expression),
      d = symbol?.declarations?.[0];
    let imp = d;
    while (imp && !ts.isImportDeclaration(imp)) imp = imp.parent;
    scope.push({
      name: n.expression.text,
      declarationKind: d ? ts.SyntaxKind[d.kind] : undefined,
      specifier: imp?.moduleSpecifier.text,
    });
  }
  ts.forEachChild(n, scopeVisit);
}
scopeVisit(scopeSource);
assert.equal(scope[0].declarationKind, "Parameter");
assert.equal(scope[0].specifier, undefined);
assert.equal(scope[1].specifier, "drizzle-orm");
assert.equal(scope[2].specifier, "other-package");
const result = {
  lexicalProviderControls: scope,
  compiler: ts.version,
  exportControls: {
    uniquePathsAccepted: true,
    collidingIndexAndFileRejected: true,
    collision,
  },
  providerControls: resolver,
  declarationStripping: {
    sourceHasHidden: true,
    runtimeHasHidden: true,
    declarationHasHidden: false,
    declarationHasVisible: true,
    publicOverloadSignaturesSurvive: survivingOverloads,
    emitDiagnostics: emit.diagnostics.map((d) => d.code),
  },
};
writeFileSync(
  join(scratch, "controls-" + ts.version + ".json"),
  JSON.stringify(result, null, 2),
);
console.log(JSON.stringify(result));
