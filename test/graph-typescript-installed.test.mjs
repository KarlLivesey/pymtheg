// SPDX-License-Identifier: MIT
// Links to installed packages: the declaring package, symbol and version
// an installed declaration proves, and no definite link where it proves none.
import assert from "node:assert/strict";
import {
  cp,
  mkdir,
  mkdtemp,
  rename,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { executeGraph } from "../dist/graph/commands.js";
import typescript from "../dist/graph/languages/typescript/index.js";
import { languageRegistry, openSqliteGraphStore } from "../dist/graph/index.js";
import * as graphStore from "../dist/graph/store.js";

const fixtures = fileURLToPath(
  new URL("fixtures/graph-typescript-installed/", import.meta.url),
);
const manifest = (name, version) =>
  JSON.stringify({ name, version, types: "index.d.ts" });

async function project() {
  const scratch = await mkdtemp(join(tmpdir(), "pymtheg-installed-types-"));
  const root = join(scratch, "checkout");
  await mkdir(root);
  const registry = languageRegistry([typescript]);
  return {
    root,
    request: (command, args = []) =>
      executeGraph({ command, args, root }, { registry }),
    read(run) {
      const store = openSqliteGraphStore(
        join(root, ".pymtheg/rebuildable/code-graph.sqlite"),
        undefined,
        { readOnly: true },
      );
      try {
        const call = (file, name) => {
          const links = graphStore
            .links(store)
            .filter(
              (link) =>
                link.file === file &&
                link.kind === "calls" &&
                link.targetName === name,
            );
          assert.equal(links.length, 1, name);
          return links[0];
        };
        return run(store, call);
      } finally {
        graphStore.close(store);
      }
    },
    async write(path, text) {
      const destination = join(root, path);
      await mkdir(dirname(destination), { recursive: true });
      await writeFile(destination, text);
    },
  };
}

const target = (link) => {
  assert.equal(link.resolution, "library", JSON.stringify(link.data));
  const rest = { ...link.libraries[0] };
  delete rest.id;
  return rest;
};

test("installed declarations prove a detached call, a mapped member and a factory's declared return type", async () => {
  const { request, read, write } = await project();
  await write(
    "package.json",
    JSON.stringify({
      dependencies: {
        "detached-runtime": "1.0.0",
        "query-kit": "^1",
        "fixture-checker": "^1",
      },
    }),
  );
  const installed = async (name, text) => {
    await write(`node_modules/${name}/package.json`, manifest(name, "1.0.0"));
    await write(`node_modules/${name}/index.d.ts`, text);
  };
  await installed(
    "detached-runtime",
    "export function render(this: void, name: string): unknown;",
  );
  await installed(
    "query-kit",
    'export type Bound = { [Name in "find"]: () => void }; export declare const screen: Bound; export type Screen<Q> = Q extends string ? { get(): void } : { [K in "x"]: () => void }; export declare const screen2: Screen<string> & { debug(): void };',
  );
  await installed(
    "wrapped-api",
    `type WithId<T> = T & { id: string };
    type Api<T> = WithId<{ run(value: T): void }>;
    type Box<T> = { value: T; run(): void };
    type Nested = Box<{ run(): void }>;
    export declare const api: Api<number>, nested: Nested;`,
  );
  await write(
    "wrapped.ts",
    'import { api, nested } from "wrapped-api"; api.run(1); nested.value.run();',
  );
  await installed(
    "fixture-checker",
    'export declare function createTypeScriptChecker(): { getRootFileNames: () => string[] }; export declare function choose(mode: "a"): { pick(): string }; export declare function choose(mode: "b"): { pick(): number };',
  );
  await write(
    "main.cjs",
    'const runtime = require("detached-runtime");\n(0, runtime.render)("svg");',
  );
  // A receiver reassigned inside the call expression is not the import.
  await write(
    "effect.cjs",
    'let runtime = require("detached-runtime");\n(runtime = {}, runtime.render)("svg");',
  );
  // Installed without declarations: a cast alone gives its type.
  await write(
    "node_modules/untyped-kit/package.json",
    manifest("untyped-kit", "1.0.0"),
  );
  await write("node_modules/untyped-kit/index.js", "module.exports = {};");
  await write(
    "mapped.ts",
    'import { screen, screen2, type Bound } from "query-kit"; import client from "untyped-kit"; screen.find(); screen2.get(); screen2.debug(); (client as Bound).find();',
  );
  await write(
    "factory.ts",
    'import { createTypeScriptChecker, choose } from "fixture-checker"; const linter = createTypeScriptChecker(); linter.getRootFileNames(); const result = choose("a"); result.pick();',
  );
  assert.equal((await request("index")).status, "ok");
  const version = (name) => ({
    version: "1.0.0",
    versionSource: `node_modules/${name}/package.json`,
  });
  read((store, call) => {
    const detached = call("main.cjs", "(expression)");
    const text = graphStore.getFile(store, "main.cjs").text;
    assert.equal(
      text.slice(detached.range.start, detached.range.end),
      "(0, runtime.render)",
    );
    assert.equal(target(detached).unit, "detached-runtime");
    assert.equal(target(detached).symbol, "render");
    assert.equal(call("effect.cjs", "(expression)").resolution, "unresolved");
    assert.deepEqual(target(call("wrapped.ts", "api.run")), {
      ecosystem: "npm",
      unit: "wrapped-api",
      symbol: "index.d.ts:Api.run",
      evidence: "declaring-owner",
      ...version("wrapped-api"),
    });
    // The wrapper's own run is a different declaration.
    assert.equal(
      call("wrapped.ts", "nested.value.run").resolution,
      "unresolved",
    );
    // A mapped member: the alias declaring the mapping, with the key.
    for (const name of ["screen.find", "(expression).find"])
      assert.deepEqual(target(call("mapped.ts", name)), {
        ecosystem: "npm",
        unit: "query-kit",
        symbol: "index.d.ts:Bound.find",
        evidence: "declaring-owner",
        ...version("query-kit"),
      });
    // A literal reached through a conditional branch or an intersection.
    for (const [name, symbol] of [
      ["screen2.get", "index.d.ts:Screen.get"],
      ["screen2.debug", "index.d.ts:screen2.debug"],
    ])
      assert.equal(target(call("mapped.ts", name)).symbol, symbol, name);
    assert.deepEqual(target(call("factory.ts", "linter.getRootFileNames")), {
      ecosystem: "npm",
      unit: "fixture-checker",
      symbol:
        "index.d.ts:ReturnType<typeof createTypeScriptChecker>.getRootFileNames",
      evidence: "declaring-owner",
      ...version("fixture-checker"),
    });
    // An overloaded factory's result is not one declaration.
    assert.equal(call("factory.ts", "result.pick").resolution, "unresolved");
  });
});

test("Deno manual mode uses an installed ESM declaration when both routes agree", async () => {
  const { request, read, write } = await project();
  const name = "manual-kit";
  const install = `node_modules/${name}`;
  const config = { nodeModulesDir: "manual" };
  const esm = {
    import: { types: "./dist/index.d.ts", default: "./dist/index.js" },
    require: { types: "./require.d.cts", default: "./require.cjs" },
  };
  const installed = (entry) =>
    write(
      `${install}/package.json`,
      JSON.stringify({
        name,
        version: "1.0.0",
        type: "module",
        exports: { ".": entry },
      }),
    );
  await write("package.json", JSON.stringify({ name: "app", type: "module" }));
  await write(
    "tsconfig.json",
    JSON.stringify({ compilerOptions: { module: "NodeNext" } }),
  );
  await write("deno.json", JSON.stringify(config));
  await write("main.ts", `import { api } from "${name}"; api.check();`);
  await installed({ "custom-source": "./alternate.ts", ...esm });
  await write(
    `${install}/dist/index.d.ts`,
    "export const api: { check(): void };",
  );
  await write(`${install}/dist/index.js`, 'throw new Error("must not run");');
  await write(`${install}/alternate.ts`, "export const api = { check() {} };");
  await request("index");
  const library = read((_, call) => target(call("main.ts", "api.check")));
  assert.equal(library.unit, name);
  assert.ok(library.symbol);

  await installed({ deno: "./alternate.ts", ...esm });
  await request("index");
  assert.equal(
    read((_, call) => call("main.ts", "api.check").resolution),
    "unresolved",
  );

  await installed(esm);
  await write("replacement.ts", "export const api = { check() {} };");
  await write(
    "deno.json",
    JSON.stringify({ ...config, imports: { [name]: "./replacement.ts" } }),
  );
  await request("index");
  const mapped = read((_, call) => call("main.ts", "api.check"));
  assert.equal(mapped.resolution, "resolved");
  assert.equal(mapped.libraries?.length ?? 0, 0);
});

test("installed declarations prove members and versions without adding checkout facts", async () => {
  const { root, request, read, write } = await project();
  for (const name of ["package.json", "tsconfig.json", "main.ts", "shadow.ts"])
    await cp(join(fixtures, name), join(root, name));
  await request("index");
  const bareUntyped = read((_, call) => target(call("main.ts", "untyped")));
  const dependencies = join(root, "node_modules");
  await cp(join(fixtures, "node_modules.fixture"), dependencies, {
    recursive: true,
  });
  const physical = ".pnpm/fixture-view@1.0.0";
  await rename(
    join(dependencies, physical, "node_modules.fixture"),
    join(dependencies, physical, "node_modules"),
  );
  await symlink(
    `${physical}/node_modules/fixture-view`,
    join(dependencies, "pnpm-view"),
    "dir",
  );

  assert.equal((await request("search", ["locator"])).sync.mode, "updated");
  read((store, call) => {
    const main = (name) => call("main.ts", name);
    assert.deepEqual(target(main("page.locator")), {
      ecosystem: "npm",
      unit: "fixture-page",
      symbol: "Page.prototype.locator",
      evidence: "declaring-owner",
      version: "1.2.3",
      versionSource: "node_modules/kit-alias/package.json",
    });
    assert.deepEqual(target(main("(expression).refresh")), {
      ecosystem: "npm",
      unit: "fixture-view",
      symbol: "View.prototype.refresh",
      evidence: "declaring-owner",
      version: "1.0.0",
      versionSource: `node_modules/${physical}/node_modules/fixture-view/package.json`,
    });
    assert.deepEqual(target(main("(expression).result")), {
      ecosystem: "npm",
      unit: "fallback-kit",
      symbol: "Fallback.prototype.result",
      evidence: "declaring-owner",
      version: "2.1.0",
      versionSource: "node_modules/@types/fallback-kit/package.json",
    });
    assert.deepEqual(target(main("untyped")), bareUntyped);
    assert.equal(
      target(main("ambientService.execute")).symbol,
      "AmbientService.prototype.execute",
    );
    assert.equal(main("shadow").resolution, "resolved");
    assert.equal(main("fetch").resolution, "resolved");
    assert.deepEqual(
      main("fetch")
        .libraries.map(({ ecosystem }) => ecosystem)
        .sort(),
      ["dom", "node"],
    );
    assert.deepEqual(
      graphStore.files(store).map(({ path }) => path),
      ["main.ts", "shadow.ts"],
    );
    assert.ok(
      graphStore
        .links(store)
        .every(({ file }) => !file.includes("node_modules")),
    );
  });

  assert.equal((await request("search", ["locator"])).sync.mode, "unchanged");
  await write(
    "node_modules/kit-alias/types/page.d.ts",
    "export interface NewPage { locator(selector: string): string } export { NewPage as Page };\n",
  );
  assert.equal((await request("search", ["locator"])).sync.mode, "updated");
  read((_, call) =>
    assert.equal(
      target(call("main.ts", "page.locator")).symbol,
      "NewPage.prototype.locator",
    ),
  );
  await write(
    "node_modules/kit-alias/package.json",
    JSON.stringify({
      name: "fixture-page",
      version: "1.2.4",
      type: "module",
      types: "types/index.d.ts",
    }),
  );
  assert.equal((await request("search", ["locator"])).sync.mode, "updated");
  read((_, call) => {
    const result = target(call("main.ts", "page.locator"));
    assert.equal(result.version, "1.2.4");
    assert.equal(result.symbol, "NewPage.prototype.locator");
  });
  await rename(dependencies, join(root, "..", "retired-fixture"));
  assert.equal((await request("search", ["locator"])).sync.mode, "updated");
  read((_, call) =>
    assert.equal(call("main.ts", "page.locator").resolution, "unresolved"),
  );
});

test("a qualified installed type uses its declaration without a runtime receiver", async () => {
  const { request, read, write } = await project();
  await write(
    "tsconfig.json",
    '{"compilerOptions":{"esModuleInterop":true},"files":["main.ts"]}',
  );
  await write(
    "main.ts",
    'import Messages from "message-kit"; export type Input = Messages.Request;',
  );
  await write(
    "node_modules/message-kit/package.json",
    manifest("message-kit", "1.0.0"),
  );
  await write(
    "node_modules/message-kit/index.d.ts",
    "declare namespace Messages { type Request = { body: string }; } export = Messages;\n",
  );
  await request("index");
  read((store) => {
    const link = graphStore
      .links(store)
      .find(
        (link) =>
          link.kind === "references" && link.targetName === "Messages.Request",
      );
    assert.equal(target(link).symbol, "Messages.Request");
  });
});

test("a named re-exported namespace keeps its installed binding even beside a failed source", async () => {
  const { request, read, write } = await project();
  await write("tsconfig.json", '{"files":["main.ts","broken.ts"]}');
  await write(
    "main.ts",
    'import { z, missing } from "zod"; export const spec = z;',
  );
  await write("broken.ts", "export const fail = ;");
  await write("node_modules/zod/package.json", manifest("zod", "4.6.6"));
  await write(
    "node_modules/zod/index.d.ts",
    'export * as z from "./namespace";',
  );
  await write(
    "node_modules/zod/namespace.d.ts",
    "export declare function string(): string;",
  );
  await request("index");
  read((store) => {
    const binding = (name) =>
      graphStore
        .links(store)
        .find(
          (link) =>
            link.kind === "imports" &&
            link.file === "main.ts" &&
            link.targetName === name,
        );
    assert.deepEqual(target(binding("z")), {
      ecosystem: "npm",
      unit: "zod",
      symbol: "z",
      evidence: "import-binding",
      version: "4.6.6",
      versionSource: "node_modules/zod/package.json",
    });
    assert.equal(binding("missing").resolution, "unresolved");
  });
});

test("same-named installed factory declarations keep separate direct and union targets", async () => {
  const { request, read, write } = await project();
  await write(
    "main.ts",
    `import { register as configure, publicApi, exportedApi } from "fixture-server/configuration";
import { register as registerFolders } from "fixture-server/folders";
import support = require("fixture-server/support");
declare const useConfiguration: boolean;
const configuration = configure();
const folders = registerFolders();
configuration.onDidChange(() => {});
folders.onDidChange(() => {});
(useConfiguration ? configuration : folders).onDidChange(() => {});
configuration.local.change();
folders.local.change();
configuration.detail.refresh();
folders.detail.refresh();
publicApi.open();
exportedApi.read();
support.list();
`,
  );
  await write(
    "node_modules/fixture-server/package.json",
    manifest("fixture-server", "1.0.0"),
  );
  await write(
    "node_modules/fixture-server/support.d.ts",
    "export = Support; declare namespace Support { function list(): string[] }",
  );
  for (const name of ["configuration", "folders"])
    await write(
      `node_modules/fixture-server/${name}.d.ts`,
      `export {};
interface Local { change(): void }
export type Detail = { refresh(): void };
export declare function register(): {
  readonly source: "${name}";
  onDidChange(action: () => void): void;
  local: Local;
  detail: Detail;
};
` +
        (name === "configuration"
          ? `interface PublicApi { open(): void }
export { PublicApi as p };
export declare const publicApi: PublicApi;
export interface ExportedApi { read(): void }
export declare const exportedApi: ExportedApi;
`
          : ""),
    );
  await request("index");
  const symbols = ["configuration", "folders"].map(
    (module) => `${module}.d.ts:ReturnType<typeof register>.onDidChange`,
  );
  read((_, call) => {
    const main = (name) => call("main.ts", name);
    assert.equal(target(main("configuration.onDidChange")).symbol, symbols[0]);
    assert.equal(target(main("folders.onDidChange")).symbol, symbols[1]);
    const union = main("(expression).onDidChange");
    assert.equal(union.resolution, "resolved");
    assert.deepEqual(
      union.libraries.map(({ symbol }) => symbol).sort(),
      symbols,
    );
    assert.equal(
      target(main("configuration.local.change")).symbol,
      "configuration.d.ts:Local.prototype.change",
    );
    assert.equal(
      target(main("folders.local.change")).symbol,
      "folders.d.ts:Local.prototype.change",
    );
    assert.equal(
      target(main("configuration.detail.refresh")).symbol,
      "configuration.d.ts:Detail.refresh",
    );
    assert.equal(
      target(main("folders.detail.refresh")).symbol,
      "folders.d.ts:Detail.refresh",
    );
    assert.equal(
      target(main("publicApi.open")).symbol,
      "PublicApi.prototype.open",
    );
    assert.equal(
      target(main("exportedApi.read")).symbol,
      "ExportedApi.prototype.read",
    );
    assert.equal(target(main("support.list")).symbol, "Support.list");
  });
  for (const [index, symbol] of symbols.entries()) {
    const { data } = await request("uses", ["fixture-server", symbol]);
    assert.deepEqual(data.classCounts, { library: 2 });
    assert.deepEqual(data.links.map(({ targetName }) => targetName).sort(), [
      "(expression).onDidChange",
      index === 0 ? "configuration.onDidChange" : "folders.onDidChange",
    ]);
  }
  const { data } = await request("uses", [
    "fixture-server",
    "ReturnType<typeof register>.onDidChange",
  ]);
  assert.deepEqual(data.links, []);
});

// C-39: the compiler's semver parser throws on some published ranges.
test("a manifest range the compiler cannot parse does not fail the importing file", async () => {
  const { request, read, write } = await project();
  await write(
    "package.json",
    JSON.stringify({ dependencies: { "drizzle-orm": "^1.0.0-beta.9-8d6992" } }),
  );
  await write(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: { strict: true, types: [] },
      include: ["src"],
    }),
  );
  await write(
    "node_modules/drizzle-orm/package.json",
    manifest("drizzle-orm", "1.0.0-beta.9-8d6992"),
  );
  await write(
    "node_modules/drizzle-orm/index.d.ts",
    "export declare function sql(): void;\n",
  );
  await write("src/main.ts", 'import { sql } from "drizzle-orm";\nsql();\n');
  await request("index");
  read((store, call) => {
    assert.notEqual(
      graphStore.getFile(store, "src/main.ts").result.status,
      "failed",
    );
    const link = target(call("src/main.ts", "sql"));
    assert.equal(link.unit, "drizzle-orm");
    assert.equal(link.symbol, "sql");
    // The version comes from the installed package, not from the range.
    assert.equal(link.versionSource, "node_modules/drizzle-orm/package.json");
  });
});
