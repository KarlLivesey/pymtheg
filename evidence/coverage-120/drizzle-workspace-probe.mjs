// SPDX-License-Identifier: MIT
// Usage: node drizzle-workspace-probe.mjs PRODUCT EXACT_INSTALLED_CHECKOUT
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
const [product, root] = process.argv.slice(2);
const ts = createRequire(path.join(product, "package.json"))("typescript");
const config = path.join(root, "integration-tests/tsconfig.json");
const errors = [];
const group = ts.getParsedCommandLineOfConfigFile(
  config,
  {},
  {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (error) => errors.push(error.code),
  },
);
if (!group || errors.length)
  throw Error("Cannot parse exact integration test config");
const candidates = group.fileNames.filter((name) =>
  /\/integration-tests\/tests\/pg\/.*\.ts$/.test(name),
);
const sample = candidates
  .map((name) => [name, fs.readFileSync(name, "utf8")])
  .filter(([, data]) => /\bdb\.(?:select|insert|execute)\b/.test(data))
  .sort((left, right) => right[1].length - left[1].length)
  .slice(0, 3);
if (sample.length !== 3) throw Error("Exact samples missing");
const orm = path.join(root, "drizzle-orm/src");
const files = ts.sys
  .readDirectory(orm, [".ts"], undefined, ["**/*.ts"])
  .map((file) => path.relative(orm, file).replace(/\.ts$/, ""))
  .sort();
const entries = new Map();
for (const entry of files) {
  const key =
    entry === "index"
      ? "drizzle-orm"
      : "drizzle-orm/" + entry.replace(/\/index$/, "");
  const options = entries.get(key) ?? [];
  options.push(path.join(orm, entry + ".ts"));
  entries.set(key, options);
}
function query(projected) {
  const host = ts.createCompilerHost(group.options);
  const cache = ts.createModuleResolutionCache(root, (x) => x, group.options);
  const original = new Map();
  const replacements = new Map();
  host.resolveModuleNameLiterals = (
    literals,
    from,
    redirects,
    options,
    source,
  ) =>
    literals.map((literal, index) => {
      const mode = ts.getModeForResolutionAtIndex(source, index, options);
      const result = ts.resolveModuleName(
        literal.text,
        from,
        options,
        host,
        cache,
        redirects,
        mode,
      );
      const entry = entries.get(literal.text);
      if (!from.startsWith(root + "/") || !entry || entry.length !== 1)
        return result;
      const key =
        literal.text + " " + (result.resolvedModule ? "found" : "absent");
      original.set(key, (original.get(key) ?? 0) + 1);
      if (!projected || result.resolvedModule) return result;
      replacements.set(literal.text, path.relative(root, entry[0]));
      return {
        ...result,
        resolvedModule: {
          resolvedFileName: entry[0],
          extension: ts.Extension.Ts,
          isExternalLibraryImport: false,
        },
      };
    });
  const program = ts.createProgram({
    rootNames: sample.map(([name]) => name),
    options: group.options,
    host,
  });
  const checker = program.getTypeChecker();
  const result = [];
  for (const [name] of sample) {
    const source = program.getSourceFile(name);
    const sites = {};
    function visit(node) {
      if (ts.isCallExpression(node) || ts.isTaggedTemplateExpression(node)) {
        const expression = ts.isCallExpression(node)
          ? node.expression
          : node.tag;
        const label = ts.isPropertyAccessExpression(expression)
          ? expression.name.text
          : ts.isIdentifier(expression)
            ? expression.text
            : undefined;
        if (
          label &&
          [
            "select",
            "insert",
            "execute",
            "from",
            "values",
            "sql",
            "eq",
            "pgTable",
            "text",
            "notNull",
          ].includes(label)
        ) {
          const signature = checker.getResolvedSignature(node);
          const declaration = signature
            ?.getDeclaration()
            ?.getSourceFile().fileName;
          const record = (sites[label] ??= {
            sites: 0,
            drizzle: 0,
            other: 0,
            none: 0,
          });
          record.sites++;
          if (declaration?.startsWith(orm + "/")) record.drizzle++;
          else if (declaration) record.other++;
          else record.none++;
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
    result.push({ file: path.relative(root, name), sites });
  }
  return {
    projected,
    programFiles: program.getSourceFiles().length,
    original: Object.fromEntries(original),
    replacements: Object.fromEntries(replacements),
    result,
  };
}
for (const projected of [false, true])
  console.log(JSON.stringify(query(projected)));
