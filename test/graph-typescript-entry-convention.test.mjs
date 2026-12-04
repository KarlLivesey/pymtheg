// SPDX-License-Identifier: MIT
// Which source a package's built output file comes from, as its bundler or
// API Extractor config says; "conflicting" when the configs give no single
// answer, so the link stays open instead of naming a guess.
import assert from "node:assert/strict";
import { test } from "node:test";
import { entryConventions } from "../dist/graph/languages/typescript/entry-convention.js";

/**
 * The route for `output` of package `/p`: the source (or roll-up entry) it
 * names, "conflicting", or undefined. `files` maps virtual paths (leading
 * slash) to text; every file is captured.
 */
function routeOf(files, output, options = {}) {
  const all = new Map(Object.entries(files));
  const captured = new Map(
    [...all].map(([path, text]) => [path.slice(1), text]),
  );
  const packageOf =
    options.packageOf ??
    ((file) =>
      file.startsWith("/p/b/")
        ? "/p/b"
        : file.startsWith("/p/")
          ? "/p"
          : undefined);
  const route = entryConventions(
    all,
    captured,
    packageOf,
    options.named ?? new Map(),
    () => options.name,
    () => options.declarationTool,
  );
  const found = route(options.root ?? "/p", output, "/p/package.json");
  return typeof found === "object" ? (found.source ?? found.entry) : found;
}

const sources = {
  "/p/src/index.ts": "export const a = 1;\n",
  "/p/src/main.ts": "export const b = 1;\n",
};

const extractor = (fields, rollup) =>
  JSON.stringify({
    mainEntryPointFilePath: "<projectFolder>/lib/index.d.ts",
    ...fields,
    dtsRollup: {
      enabled: true,
      untrimmedFilePath: "<projectFolder>/dist/index.d.ts",
      ...rollup,
    },
  });
const tsup = (entry) => `export default { entry: ${entry} };\n`;
const rollup = (input, output) =>
  `export default { input: ${input}, output: ${output} };\n`;
const dts = "/p/dist/index.d.ts";
const main = "/p/src/main.ts";
const twin = "/p/src/index.ts";

test("bundler and API Extractor configs name an output's source, or none", () => {
  for (const [label, config, expected, output = dts] of [
    [
      "tsup entry object",
      { "tsup.config.ts": tsup('{ index: "src/main.ts" } as const') },
      main,
    ],
    [
      "tsup entry array",
      { "tsup.config.ts": tsup('["src/main.ts"]') },
      main,
      "/p/dist/main.d.ts",
    ],
    [
      "defineConfig callback",
      {
        "tsup.config.ts":
          'export default defineConfig(() => ({ entry: { index: "src/main.ts" } }));\n',
      },
      main,
    ],
    [
      "exported constant",
      {
        "tsup.config.ts":
          'const config = { entry: { index: "src/main.ts" } };\nexport default config;\n',
      },
      main,
    ],
    [
      "callback config array",
      {
        "tsup.config.ts":
          'export default defineConfig(() => { const cfg = { entry: { index: "src/main.ts" } }; return [cfg]; });',
      },
      main,
    ],
    [
      "rollup output file",
      {
        "rollup.config.mjs": rollup(
          '"src/main.ts"',
          '{ file: "dist/index.d.ts" }',
        ),
      },
      main,
    ],
    [
      "rollup [name] entry file",
      {
        "rollup.config.mjs": rollup(
          '{ index: "src/main.ts" }',
          '{ dir: "dist", entryFileNames: "[name].mjs" }',
        ),
      },
      main,
    ],
    [
      "JSON field from a relative file",
      {
        "lib/package.json": '{"source":"src/main.ts"}',
        "tsup.config.ts":
          'import pkg from "./lib/package.json";\nexport default { entry: pkg.source };\n',
      },
      main,
      "/p/dist/main.d.ts",
    ],
    [
      "API Extractor roll-up",
      { "api-extractor.json": extractor({}, {}) },
      "/p/lib/index.d.ts",
    ],
    [
      "no entry list leaves the twin",
      { "tsup.config.ts": "export default { format: ['esm'] };\n" },
      twin,
    ],
    [
      "config in a subfolder leaves the twin",
      { "examples/vite.config.ts": tsup('{ index: "src/main.ts" }') },
      twin,
    ],
    [
      "roll-up not enabled leaves the twin",
      { "api-extractor.json": extractor({}, { enabled: false }) },
      twin,
    ],
    [
      "output outside the config's folder",
      { "tsup.config.ts": tsup('{ index: "src/main.ts" }') },
      undefined,
      "/p/libs/index.d.ts",
    ],
    [
      "cycle of constants",
      {
        "tsup.config.ts":
          "const a = b;\nconst b = a;\nexport default { entry: a };\n",
      },
      "conflicting",
    ],
    [
      "opaque imported config",
      {
        "rollup.config.mjs":
          'import cfg from "./shared"; export default defineConfig(() => [cfg]);',
      },
      "conflicting",
    ],
    [
      "missing source",
      { "tsup.config.ts": tsup('{ index: "src/missing.ts" }') },
      "conflicting",
    ],
    [
      "several inputs",
      {
        "rollup.config.mjs": rollup(
          '["src/main.ts", "src/index.ts"]',
          '{ file: "dist/index.d.ts" }',
        ),
      },
      "conflicting",
    ],
    [
      "two configs disagree",
      {
        "tsup.config.ts": tsup('{ index: "src/main.ts" }'),
        "vite.config.ts": tsup('{ index: "src/index.ts" }'),
      },
      "conflicting",
    ],
    [
      "hashed entry file names",
      {
        "rollup.config.mjs": rollup(
          '{ index: "src/main.ts" }',
          '{ dir: "dist", entryFileNames: "[name]-[hash].js" }',
        ),
      },
      "conflicting",
    ],
    [
      "unparseable API Extractor config",
      { "api-extractor.json": "{ not json" },
      "conflicting",
    ],
    [
      "API Extractor extends cycle",
      {
        "api-extractor.json": JSON.stringify({ extends: "./a.json" }),
        "a.json": JSON.stringify({ extends: "./api-extractor.json" }),
      },
      "conflicting",
    ],
    [
      "two roll-ups of one output",
      {
        "api-extractor.json": extractor({}, {}),
        "api-extractor.other.json": extractor(
          { mainEntryPointFilePath: "<projectFolder>/lib/other.d.ts" },
          {},
        ),
      },
      "conflicting",
    ],
  ]) {
    const files = { ...sources };
    for (const [path, text] of Object.entries(config))
      files[`/p/${path}`] = text;
    assert.equal(routeOf(files, output), expected, label);
  }
});

test("a declaration tool named by the package must account for the output", () => {
  const files = (rollup) => ({
    ...sources,
    "/p/api-extractor.json": extractor({}, rollup),
  });
  const api = { declarationTool: "api-extractor" };
  assert.equal(routeOf(files({}), dts, api), "/p/lib/index.d.ts");
  assert.equal(routeOf(files({ enabled: false }), dts, api), "conflicting");
  assert.equal(
    routeOf(files({}), dts, { declarationTool: "dts-bundle-generator" }),
    "conflicting",
  );
});
