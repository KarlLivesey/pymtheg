// SPDX-License-Identifier: MIT
// C-46 review 6: the convention rules one at a time, on the convention
// reader itself (entryConventions over in-memory files), so that each rule
// the mutation pass disables has a test that fails without it.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  entryConventions,
  namedConfigs,
} from "../dist/graph/languages/typescript/entry-convention.js";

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

test("entry data through parentheses and `as const`", () => {
  assert.equal(
    routeOf(
      {
        ...sources,
        "/p/tsup.config.ts":
          'export default { entry: { index: "src/main.ts" } as const };\n',
      },
      "/p/dist/index.d.ts",
    ),
    "/p/src/main.ts",
  );
});

test("entry data as an array of paths", () => {
  assert.equal(
    routeOf(
      {
        ...sources,
        "/p/tsup.config.ts": 'export default { entry: ["src/main.ts"] };\n',
      },
      "/p/dist/main.d.ts",
    ),
    "/p/src/main.ts",
  );
});

test("a cycle of constants is not data, and ends", () => {
  assert.equal(
    routeOf(
      {
        ...sources,
        "/p/tsup.config.ts":
          "const a = b;\nconst b = a;\nexport default { entry: a };\n",
      },
      "/p/dist/index.d.ts",
    ),
    "conflicting",
  );
});

test("an exported config that cycles through constants is not data, and ends", () => {
  assert.equal(
    routeOf(
      {
        ...sources,
        "/p/tsup.config.ts":
          'const c = d;\nconst d = c;\nconst e = { entry: { index: "src/main.ts" } };\nvoid e;\nexport default c;\n',
      },
      "/p/dist/index.d.ts",
    ),
    "conflicting",
  );
});

test("an exported config reached through a function or a constant is data", () => {
  for (const text of [
    'export default defineConfig(() => ({ entry: { index: "src/main.ts" } }));\n',
    'const config = { entry: { index: "src/main.ts" } };\nexport default config;\n',
  ])
    assert.equal(
      routeOf({ ...sources, "/p/tsup.config.ts": text }, "/p/dist/index.d.ts"),
      "/p/src/main.ts",
      text,
    );
});

test("callback entries use the scope where the entry and its aliases were declared", () => {
  for (const [config, expected] of [
    [
      'const entries = { index: "src/index.ts" }; export default defineConfig(() => { const entries = { index: "src/main.ts" }; return { entry: entries }; });',
      "/p/src/main.ts",
    ],
    [
      'const entries = { index: "src/main.ts" }; const alias = entries; export default defineConfig(() => { const entries = { index: "src/index.ts" }; return { entry: alias }; });',
      "/p/src/main.ts",
    ],
    [
      'import pkg from "./package.json"; export default defineConfig((pkg) => ({ entry: pkg.source }));',
      "conflicting",
    ],
  ])
    assert.equal(
      routeOf(
        {
          ...sources,
          "/p/package.json": '{"source":"src/index.ts"}',
          "/p/tsup.config.ts": config,
        },
        "/p/dist/index.d.ts",
      ),
      expected,
      config,
    );
});

for (const [label, config] of [
  [
    "a default parameter",
    'const entry = "./src/index.ts"; export default defineConfig((opts = { input: entry, output: { file: "dist/index.js" } }) => { const entry = "./src/main.ts"; return { ...opts, input: "./src/index.ts" }; });',
  ],
  [
    "an unused local",
    'export default defineConfig(() => { const unused = { input: "./src/main.ts", output: { file: "dist/index.js" } }; return { input: "./src/index.ts" }; });',
  ],
])
  test(`callback output ignores ${label}`, () => {
    assert.equal(
      routeOf(
        { ...sources, "/p/rollup.config.mjs": config },
        "/p/dist/index.js",
      ),
      "/p/src/index.ts",
    );
  });

for (const [configName, entry, output] of [
  [
    "rollup.config.mjs",
    '{ input: "./src/main.ts", output: { file: "dist/index.js" } }',
    "/p/dist/index.js",
  ],
  [
    "tsup.config.ts",
    '{ entry: { index: "src/main.ts" } }',
    "/p/dist/index.d.ts",
  ],
])
  test(`callback config arrays follow local entries in ${configName}`, () => {
    const config = `export default defineConfig(() => { const cfg = ${entry}; return [cfg]; });`;
    assert.equal(
      routeOf({ ...sources, [`/p/${configName}`]: config }, output),
      "/p/src/main.ts",
    );
  });

test("an empty callback config array leaves the source twin available", () => {
  assert.equal(
    routeOf(
      {
        ...sources,
        "/p/tsup.config.ts": "export default defineConfig(() => []);",
      },
      "/p/dist/index.d.ts",
    ),
    "/p/src/index.ts",
  );
});

test("a callback config array with an opaque element cannot use a source twin", () => {
  assert.equal(
    routeOf(
      {
        ...sources,
        "/p/rollup.config.mjs":
          'import cfg from "./shared"; export default defineConfig(() => [cfg]);',
      },
      "/p/dist/index.js",
    ),
    "conflicting",
  );
});

test("a JSON field is read only from a relative JSON file", () => {
  const files = {
    ...sources,
    "/p/lib/package.json": '{"source":"src/main.ts"}',
    "/p/tsup.config.ts":
      'import pkg from "lib/package.json";\nexport default { entry: pkg.source };\n',
  };
  assert.equal(routeOf(files, "/p/dist/main.d.ts"), "conflicting");
  files["/p/tsup.config.ts"] =
    'import pkg from "./lib/package.json";\nexport default { entry: pkg.source };\n';
  assert.equal(routeOf(files, "/p/dist/main.d.ts"), "/p/src/main.ts");
});

test("scripts that are not strings name no config", () => {
  assert.deepEqual(
    namedConfigs("/p", { odd: 5, build: "tsup -c tsup.lib.ts" }),
    ["/p/tsup.lib.ts"],
  );
});

test("a config a parent package's script names is not the nested package's own", () => {
  const files = {
    "/p/b/src/index.ts": "export const a = 1;\n",
    "/p/b/src/other.ts": "export const b = 1;\n",
    "/p/b/tsup.config.ts":
      'export default { entry: { index: "src/other.ts" } };\n',
  };
  const named = new Map([["/p", ["/p/b/tsup.config.ts"]]]);
  assert.equal(
    routeOf(files, "/p/b/dist/index.d.ts", { named, root: "/p/b" }),
    "/p/b/src/index.ts",
  );
});

test("a file in no package is skipped", () => {
  assert.equal(
    routeOf(
      {
        ...sources,
        "/elsewhere/tsup.config.ts":
          'export default { entry: { index: "src/main.ts" } };\n',
      },
      "/p/dist/index.d.ts",
    ),
    "/p/src/index.ts",
  );
});

test("a bundler config in a subfolder is not the package's", () => {
  assert.equal(
    routeOf(
      {
        ...sources,
        "/p/examples/vite.config.ts":
          'export default { entry: { index: "src/main.ts" } };\n',
      },
      "/p/dist/index.d.ts",
    ),
    "/p/src/index.ts",
  );
});

test("an API Extractor config at the package root that does not parse gives no route", () => {
  assert.equal(
    routeOf(
      { ...sources, "/p/api-extractor.json": "{ not json" },
      "/p/dist/index.d.ts",
    ),
    "conflicting",
  );
});

test("an API Extractor config extending a missing base, or a package, gives no route", () => {
  const own = (base) =>
    JSON.stringify({
      extends: base,
      mainEntryPointFilePath: "<projectFolder>/lib/index.d.ts",
      dtsRollup: {
        enabled: true,
        untrimmedFilePath: "<projectFolder>/dist/index.d.ts",
      },
    });
  assert.equal(
    routeOf(
      { ...sources, "/p/api-extractor.json": own("./missing.json") },
      "/p/dist/index.d.ts",
    ),
    "conflicting",
  );
  assert.equal(
    routeOf(
      {
        ...sources,
        "/p/api-extractor.json": own("base/api-extractor-base.json"),
        "/p/base/api-extractor-base.json": "{}",
      },
      "/p/dist/index.d.ts",
    ),
    "conflicting",
  );
});

test("an API Extractor extends cycle gives no route, and ends", () => {
  assert.equal(
    routeOf(
      {
        ...sources,
        "/p/api-extractor.json": JSON.stringify({ extends: "./a.json" }),
        "/p/a.json": JSON.stringify({ extends: "./api-extractor.json" }),
      },
      "/p/dist/index.d.ts",
    ),
    "conflicting",
  );
});

test("an API Extractor config in no package is skipped", () => {
  assert.equal(
    routeOf(
      { ...sources, "/elsewhere/api-extractor.json": "{}" },
      "/p/dist/index.d.ts",
    ),
    "/p/src/index.ts",
  );
});

test("a bundler config without an entry list leaves the twin", () => {
  assert.equal(
    routeOf(
      {
        ...sources,
        "/p/tsup.config.ts": "export default { format: ['esm'] };\n",
      },
      "/p/dist/index.d.ts",
    ),
    "/p/src/index.ts",
  );
});

test("an output file written from several inputs, or from a missing one, gives no route", () => {
  for (const input of ['["src/main.ts", "src/index.ts"]', '"src/missing.ts"'])
    assert.equal(
      routeOf(
        {
          ...sources,
          "/p/rollup.config.mjs": `export default { input: ${input}, output: { file: "dist/index.d.ts" } };\n`,
        },
        "/p/dist/index.d.ts",
      ),
      "conflicting",
      input,
    );
});

test("a config object writing exactly this file decides it over the dir rule", () => {
  assert.equal(
    routeOf(
      {
        ...sources,
        "/p/rollup.config.mjs":
          'export default [{ input: "src/main.ts", output: { file: "dist/index.d.ts" } }, { input: { index: "src/index.ts" }, output: { dir: "dist" } }];\n',
      },
      "/p/dist/index.d.ts",
    ),
    "/p/src/main.ts",
  );
});

test("the dir rule maps only outputs under the config's folder", () => {
  assert.equal(
    routeOf(
      {
        ...sources,
        "/p/tsup.config.ts":
          'export default { entry: { index: "src/main.ts" } };\n',
      },
      "/p/libs/index.d.ts",
    ),
    undefined,
  );
});

test("an entry naming a missing source gives no route", () => {
  assert.equal(
    routeOf(
      {
        ...sources,
        "/p/tsup.config.ts":
          'export default { entry: { index: "src/missing.ts" } };\n',
      },
      "/p/dist/index.d.ts",
    ),
    "conflicting",
  );
});

test("two configs naming different sources for one output give no route", () => {
  assert.equal(
    routeOf(
      {
        ...sources,
        "/p/tsup.config.ts":
          'export default { entry: { index: "src/main.ts" } };\n',
        "/p/vite.config.ts":
          'export default { entry: { index: "src/index.ts" } };\n',
      },
      "/p/dist/index.d.ts",
    ),
    "conflicting",
  );
});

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

test("an API Extractor roll-up that is not enabled gives no roll-up route", () => {
  assert.equal(
    routeOf(
      {
        ...sources,
        "/p/api-extractor.json": extractor({}, { enabled: false }),
      },
      "/p/dist/index.d.ts",
    ),
    "/p/src/index.ts",
  );
  assert.equal(
    routeOf(
      { ...sources, "/p/api-extractor.json": extractor({}, {}) },
      "/p/dist/index.d.ts",
    ),
    "/p/lib/index.d.ts",
  );
});

test("PR 67 follow-up: a named declaration producer must be accounted for", () => {
  const output = "/p/dist/index.d.ts";
  const config = (rollup) => ({
    ...sources,
    "/p/api-extractor.json": extractor({}, rollup),
  });
  const api = { declarationTool: "api-extractor" };
  assert.equal(routeOf(config({ enabled: false }), output, api), "conflicting");
  assert.equal(routeOf(config({}), output, api), "/p/lib/index.d.ts");
  assert.equal(
    routeOf(config({}), output, { declarationTool: "dts-bundle-generator" }),
    "conflicting",
  );
  assert.equal(
    routeOf(
      config({ untrimmedFilePath: "<projectFolder>/dist/other.d.ts" }),
      output,
      api,
    ),
    "/p/src/index.ts",
  );
});

test("a roll-up whose main entry is not a declaration file gives no route", () => {
  assert.equal(
    routeOf(
      {
        ...sources,
        "/p/api-extractor.json": extractor(
          { mainEntryPointFilePath: "<projectFolder>/lib/index.js" },
          {},
        ),
      },
      "/p/dist/index.d.ts",
    ),
    "conflicting",
  );
});

test("two roll-ups of one output from different main entries give no route", () => {
  assert.equal(
    routeOf(
      {
        ...sources,
        "/p/api-extractor.json": extractor({}, {}),
        "/p/api-extractor.other.json": extractor(
          { mainEntryPointFilePath: "<projectFolder>/lib/other.d.ts" },
          {},
        ),
      },
      "/p/dist/index.d.ts",
    ),
    "conflicting",
  );
});

test("an output named by entryFileNames other than [name] and an extension gives no route", () => {
  const config = (names) =>
    `export default { input: { index: "src/main.ts" }, output: { dir: "dist", entryFileNames: ${names} } };\n`;
  for (const names of [
    "(chunk) => `${chunk.name}.d.ts`",
    '"[name]-[hash].js"',
    '"cjs/[name].js"',
  ])
    assert.equal(
      routeOf(
        { ...sources, "/p/rollup.config.mjs": config(names) },
        "/p/dist/index.d.ts",
      ),
      "conflicting",
      names,
    );
  assert.equal(
    routeOf(
      { ...sources, "/p/rollup.config.mjs": config('"[name].mjs"') },
      "/p/dist/index.d.ts",
    ),
    "/p/src/main.ts",
  );
});
