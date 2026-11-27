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
  const captured = new Map([...all].map(([path, text]) => [path.slice(1), text]));
  const packageOf =
    options.packageOf ??
    ((file) =>
      file.startsWith("/p/b/") ? "/p/b" : file.startsWith("/p/") ? "/p" : undefined);
  const route = entryConventions(
    all,
    captured,
    packageOf,
    options.named ?? new Map(),
    () => options.name,
    () => !!options.rollupNamed,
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
      { ...sources, "/p/tsup.config.ts": 'export default { entry: { index: "src/main.ts" } as const };\n' },
      "/p/dist/index.d.ts",
    ),
    "/p/src/main.ts",
  );
});

test("entry data as an array of paths", () => {
  assert.equal(
    routeOf(
      { ...sources, "/p/tsup.config.ts": 'export default { entry: ["src/main.ts"] };\n' },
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
        "/p/tsup.config.ts": "const a = b;\nconst b = a;\nexport default { entry: a };\n",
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
        "/p/tsup.config.ts": 'const c = d;\nconst d = c;\nconst e = { entry: { index: "src/main.ts" } };\nvoid e;\nexport default c;\n',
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

test("a JSON field is read only from a relative JSON file", () => {
  const files = {
    ...sources,
    "/p/lib/package.json": '{"source":"src/main.ts"}',
    "/p/tsup.config.ts": 'import pkg from "lib/package.json";\nexport default { entry: { index: pkg.source } };\n',
  };
  assert.equal(routeOf(files, "/p/dist/index.d.ts"), "conflicting");
  files["/p/tsup.config.ts"] =
    'import pkg from "./lib/package.json";\nexport default { entry: { index: pkg.source } };\n';
  assert.equal(routeOf(files, "/p/dist/index.d.ts"), "/p/src/main.ts");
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
    "/p/b/tsup.config.ts": 'export default { entry: { index: "src/other.ts" } };\n',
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
      { ...sources, "/elsewhere/tsup.config.ts": 'export default { entry: { index: "src/main.ts" } };\n' },
      "/p/dist/index.d.ts",
    ),
    "/p/src/index.ts",
  );
});

test("a bundler config in a subfolder is not the package's", () => {
  assert.equal(
    routeOf(
      { ...sources, "/p/examples/vite.config.ts": 'export default { entry: { index: "src/main.ts" } };\n' },
      "/p/dist/index.d.ts",
    ),
    "/p/src/index.ts",
  );
});

test("an API Extractor config at the package root that does not parse gives no route", () => {
  assert.equal(
    routeOf({ ...sources, "/p/api-extractor.json": "{ not json" }, "/p/dist/index.d.ts"),
    "conflicting",
  );
});

test("an API Extractor config extending a missing base, or a package, gives no route", () => {
  const own = (base) =>
    JSON.stringify({
      extends: base,
      mainEntryPointFilePath: "<projectFolder>/lib/index.d.ts",
      dtsRollup: { enabled: true, untrimmedFilePath: "<projectFolder>/dist/index.d.ts" },
    });
  assert.equal(
    routeOf({ ...sources, "/p/api-extractor.json": own("./missing.json") }, "/p/dist/index.d.ts"),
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
