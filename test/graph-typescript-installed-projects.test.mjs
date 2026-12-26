// SPDX-License-Identifier: MIT
// Which installed or workspace package and which tsconfig decide a link in
// a workspace: versions per workspace, overrides, unbuilt entries, shared
// base configs and configs extended by package name.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rename, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { executeGraph } from "../dist/graph/commands.js";
import typescript from "../dist/graph/languages/typescript/index.js";
import { languageRegistry, openSqliteGraphStore } from "../dist/graph/index.js";
import * as graphStore from "../dist/graph/store.js";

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

test("workspace resolution keeps installed versions separate and blocks escaping symlinks", async () => {
  const { root, request, read, write } = await project();
  const outside = join(root, "..", "outside");
  await mkdir(outside);
  await writeFile(
    join(outside, "package.json"),
    manifest("outside-kit", "1.0.0"),
  );
  await writeFile(
    join(outside, "index.d.ts"),
    "export declare function outside(): { escaped(): void };\n",
  );
  for (const [workspace, version] of [
    ["one", "1.0.0"],
    ["two", "2.0.0"],
  ]) {
    await write(`${workspace}/tsconfig.json`, '{"files":["main.ts"]}');
    await write(
      `${workspace}/main.ts`,
      'import { create } from "versioned-kit"; import { outside } from "outside-kit"; const value = create(); value.method(); const unsafe = outside(); unsafe.escaped();',
    );
    await write(
      `${workspace}/node_modules/versioned-kit/package.json`,
      manifest("versioned-kit", version),
    );
    await write(
      `${workspace}/node_modules/versioned-kit/index.d.ts`,
      "export declare function create(): Value; export interface Value { method(): void }\n",
    );
    await symlink(
      outside,
      join(root, workspace, "node_modules/outside-kit"),
      "dir",
    );
  }
  // One workspace replaces a library of the compiler. A project in a folder
  // below it, without installed packages of its own, sees the replacement.
  await write(
    "one/node_modules/@typescript/lib-dom/package.json",
    manifest("@typescript/lib-dom", "3.0.0"),
  );
  await write(
    "one/node_modules/@typescript/lib-dom/index.d.ts",
    "declare function replaced(): void;\n",
  );
  for (const folder of ["one/below", "two/below"]) {
    await write(`${folder}/tsconfig.json`, '{"files":["use.ts"]}');
    await write(`${folder}/use.ts`, "replaced();\n");
  }
  await request("index");
  read((_, call) => {
    assert.equal(
      target(call("one/below/use.ts", "replaced")).unit,
      "@typescript/lib-dom",
    );
    assert.equal(call("two/below/use.ts", "replaced").resolution, "unresolved");
    for (const [workspace, version] of [
      ["one", "1.0.0"],
      ["two", "2.0.0"],
    ]) {
      const link = target(call(`${workspace}/main.ts`, "value.method"));
      assert.equal(link.symbol, "Value.prototype.method");
      assert.equal(link.version, version);
      assert.equal(
        link.versionSource,
        `${workspace}/node_modules/versioned-kit/package.json`,
      );
      assert.equal(
        call(`${workspace}/main.ts`, "unsafe.escaped").resolution,
        "unresolved",
      );
    }
  });
});

test("an installed override wins over an inferred workspace package", async () => {
  const { root, request, read, write } = await project();
  await write("package.json", '{"packageManager":"pnpm@10.15.1"}');
  await write(
    "pnpm-workspace.yaml",
    'packages:\n  - "packages/*"\nlinkWorkspacePackages: true\noverrides:\n  zod: 4.6.6\n',
  );
  await write(
    "packages/app/package.json",
    '{"name":"app","dependencies":{"zod":"^3"}}',
  );
  await write(
    "packages/app/tsconfig.json",
    '{"compilerOptions":{"module":"Node16"},"files":["main.ts"]}',
  );
  const file = "packages/app/main.ts";
  await write(file, 'import { z } from "zod"; z.string();');
  await write(
    "packages/zod/package.json",
    '{"name":"zod","version":"3.24.0","types":"index.ts"}',
  );
  await write(
    "packages/zod/index.ts",
    "export namespace z { export function string() { return 'workspace'; } }",
  );
  const imports = (store) =>
    graphStore
      .links(store)
      .find((link) => link.file === file && link.kind === "imports");
  const local = () =>
    read((store, call) => {
      for (const link of [imports(store), call(file, "z.string")]) {
        assert.equal(link.resolution, "resolved");
        assert.equal(
          graphStore.findSymbols(store).find(({ id }) => id === link.targetId)
            ?.file,
          "packages/zod/index.ts",
        );
      }
    });
  await request("index");
  local();
  const physical = "node_modules/.pnpm/zod@4.6.6/node_modules/zod";
  await write(
    `${physical}/package.json`,
    '{"name":"zod","version":"4.6.6","types":"index.d.cts"}',
  );
  await write(
    `${physical}/index.d.cts`,
    "export declare namespace z { function string(): number; }",
  );
  // A hoisted physical package must win even over a nearer synthetic link.
  const installed = join(root, "node_modules/zod");
  await symlink(".pnpm/zod@4.6.6/node_modules/zod", installed, "dir");
  await request("index");
  read((store, call) => {
    const module = target(imports(store));
    assert.equal(module.unit, "zod");
    assert.equal(module.version, "4.6.6");
    const member = target(call(file, "z.string"));
    assert.equal(member.symbol, "z.string");
    assert.equal(member.versionSource, `${physical}/package.json`);
  });
  await rename(installed, join(root, "node_modules/old-zod"));
  await symlink("../packages/zod", installed, "dir");
  await request("index");
  local();
  // Declared as the workspace's own: a copy of it that is installed is that
  // package, another version is not.
  await write(
    "packages/app/package.json",
    '{"name":"app","dependencies":{"zod":"workspace:*"}}',
  );
  await rename(installed, join(root, "node_modules/linked-zod"));
  await symlink(".pnpm/zod@4.6.6/node_modules/zod", installed, "dir");
  await request("index");
  read((_, call) =>
    assert.equal(target(call(file, "z.string")).version, "4.6.6"),
  );
  await write(
    `${physical}/package.json`,
    '{"name":"zod","version":"3.24.0","types":"index.d.cts"}',
  );
  await request("index");
  local();
});

test("a physical workspace link with an unbuilt entry names the missing output", async () => {
  const { root, request, read, write } = await project();
  await write("package.json", '{"workspaces":["packages/*"]}');
  await write(
    "packages/ui/package.json",
    '{"name":"fixture-ui","version":"1.0.0","types":"dist/index.d.ts"}',
  );
  await write(
    "packages/ui/tsconfig.json",
    '{"compilerOptions":{"rootDir":"src","outDir":"dist"},"files":["src/index.ts"]}',
  );
  await write("packages/ui/src/index.ts", "export const button = 1;");
  await write(
    "packages/app/package.json",
    '{"name":"fixture-app","dependencies":{"fixture-ui":"^1"},"devDependencies":{"@types/node":"^24"}}',
  );
  await write(
    "packages/app/tsconfig.json",
    '{"compilerOptions":{"types":[],"lib":["ES2022","DOM"]},"files":["main.ts"]}',
  );
  await write(
    "packages/app/main.ts",
    'import { button } from "./ui"; import "typed"; console.log(button);',
  );
  await write("packages/app/ui.ts", 'export { button } from "fixture-ui";');
  await write("node_modules/typed/package.json", manifest("typed", "1.0.0"));
  await write("node_modules/typed/index.d.ts", "export {};");
  await symlink("../packages/ui", join(root, "node_modules/fixture-ui"), "dir");
  await request("index");
  read((store, call) => {
    const link = graphStore
      .links(store)
      .find(
        (link) => link.kind === "imports" && link.targetName === "fixture-ui",
      );
    assert.equal(link.resolution, "unresolved");
    assert.equal(link.data.reason, "workspace-build-output-missing");
    const imported = graphStore
      .links(store)
      .find(
        (link) =>
          link.file === "packages/app/main.ts" &&
          link.kind === "imports" &&
          link.targetName === "button",
      );
    assert.equal(imported.resolution, "unresolved");
    assert.equal(imported.data.reason, "workspace-build-output-missing");
    // @types/node is expected but not installed: globals are withheld.
    const log = call("packages/app/main.ts", "console.log");
    assert.equal(log.data.reason, "missing-global-types");
  });
  // Many editors save a file by putting another in its place: the folder the
  // link leads to has another time then, and is the same.
  const side = "packages/ui/side.ts";
  await write(side, "export function side() { return 1; }");
  await request("index");
  await write(`${side}.next`, "export function side() { return 2; }");
  await rename(join(root, `${side}.next`), join(root, side));
  const { sync } = await request("index");
  assert.deepEqual(sync.report.analysisPaths, [
    { module: "typescript", path: "scoped" },
  ]);
});

test("a physical workspace link follows Astro's declaration-only subpath layout", async () => {
  const { root, request, read, write } = await project();
  const manifest = (build) =>
    JSON.stringify({
      name: "@astrojs/internal-helpers",
      type: "module",
      exports: { "./path": "./dist/path.js" },
      scripts: { build },
    });
  await write("package.json", '{"type":"module"}');
  await write(
    "main.ts",
    'import { prependForwardSlash } from "@astrojs/internal-helpers/path"; prependForwardSlash("docs");',
  );
  await write(
    "checkout-helpers/package.json",
    manifest("tsc -p tsconfig.build.json"),
  );
  await write(
    "checkout-helpers/tsconfig.build.json",
    '{"compilerOptions":{"module":"NodeNext","rootDir":"src","outDir":"dist","declaration":true,"emitDeclarationOnly":true},"include":["src"]}',
  );
  await write(
    "checkout-helpers/src/path.ts",
    'export function prependForwardSlash(path: string) { return "/" + path; } declare global { interface Shared { go(): void } }',
  );
  // Installed packages that use the name of the entry's global type: `own` for
  // a type of its own, `half` for a value only, `through` by `globalThis` too.
  // `script` adds to the global, which reaches every file of its program.
  for (const [name, text] of [
    [
      "own",
      "interface Shared { mine: string } export declare const own: Shared;",
    ],
    ["half", "declare const Shared: Shared; export { Shared as half };"],
    [
      "through",
      "interface Shared { mine: string } export declare const through: globalThis.Shared;",
    ],
    ["script", "interface Shared { merged(): void }"],
  ]) {
    await write(
      `node_modules/${name}/package.json`,
      `{"name":"${name}","version":"1.0.0","types":"index.d.ts"}`,
    );
    await write(`node_modules/${name}/index.d.ts`, text);
  }
  const config = (...files) =>
    JSON.stringify({ compilerOptions: { module: "NodeNext" }, files });
  await write(
    "tsconfig.json",
    config("main.ts", "own.ts", "half.ts", "through.ts"),
  );
  await write("merged/tsconfig.json", config("main.ts", "apart.ts"));
  await write("own.ts", 'import { own } from "own"; own.mine.trim();');
  await write("half.ts", 'import { half } from "half"; half.go();');
  await write("through.ts", 'import { through } from "through"; through.go();');
  await write("merged/package.json", '{"type":"module"}');
  await write(
    "merged/main.ts",
    '/// <reference types="script" />\nimport "@astrojs/internal-helpers/path";',
  );
  await write("merged/apart.ts", "export const list = [1]; list.map(String);");
  await mkdir(join(root, "node_modules/@astrojs"), { recursive: true });
  await symlink(
    "../../checkout-helpers",
    join(root, "node_modules/@astrojs/internal-helpers"),
    "dir",
  );
  await request("index");
  const check = (assumed) =>
    read((store, call) => {
      const link = call("main.ts", "prependForwardSlash");
      assert.equal(link.resolution, "resolved");
      assert.equal(
        graphStore.findSymbols(store).find(({ id }) => id === link.targetId)
          ?.file,
        "checkout-helpers/src/path.ts",
      );
      assert.deepEqual(link.data.unbuiltEntry, {
        proof: "tsconfig-emit",
        build: "checkout-helpers/package.json",
        config: "checkout-helpers/tsconfig.build.json",
        output: "checkout-helpers/dist/path.d.ts",
        source: "checkout-helpers/src/path.ts",
        ...(assumed && { assumed: true }),
      });
      assert.deepEqual(
        link.data.assumes,
        assumed ? ["ts-unbuilt-entry-is-compiler-emit"] : undefined,
      );
      for (const [file, name, reaches] of [
        ["own.ts", "own.mine.trim", false],
        ["half.ts", "half.go", true],
        ["through.ts", "through.go", true],
        ["merged/apart.ts", "list.map", true],
      ]) {
        const found = call(file, name);
        assert.notEqual(found.resolution, "unresolved", name);
        assert.deepEqual(
          found.data.assumes,
          assumed && reaches
            ? ["ts-unbuilt-entry-is-compiler-emit"]
            : undefined,
          name,
        );
      }
    });
  check(false);
  // Without a plain tsc build, the declared entry is assumed compiler emit.
  await write("checkout-helpers/package.json", manifest("pack-tool"));
  await request("index");
  check(true);
});

// Shared test-global declarations: Vitest's `vitest/globals` and Jest's
// `@types/jest`, each declaring a global `expect`.
async function testGlobals(write) {
  await write("node_modules/vitest/package.json", manifest("vitest", "1.0.0"));
  await write(
    "node_modules/vitest/globals.d.ts",
    "declare global { function expect(value: unknown): void; }\nexport {};\n",
  );
  await write(
    "node_modules/@types/jest/package.json",
    manifest("@types/jest", "1.0.0"),
  );
  await write(
    "node_modules/@types/jest/index.d.ts",
    "declare function expect(value: unknown): void;\n",
  );
}
const ownerOf = (store, path) => graphStore.getFile(store, path).result.data;

test("a base config that projects only extend does not compete for their files (solution with build and spec configs)", async () => {
  // The shape of a solution config referencing a build config that excludes
  // tests and a spec config with Vitest globals, both extending one base
  // that selects nothing of its own.
  const { request, read, write } = await project();
  await testGlobals(write);
  await write(
    "tsconfig.json",
    JSON.stringify({
      files: [],
      references: [
        { path: "./tsconfig.build.json" },
        { path: "./tsconfig.spec.json" },
      ],
    }),
  );
  await write(
    "tsconfig.base.json",
    JSON.stringify({
      compilerOptions: {
        strict: true,
        types: [],
        moduleResolution: "Bundler",
        module: "ESNext",
      },
    }),
  );
  await write(
    "tsconfig.build.json",
    JSON.stringify({
      extends: "./tsconfig.base.json",
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts"],
    }),
  );
  await write(
    "tsconfig.spec.json",
    JSON.stringify({
      extends: "./tsconfig.base.json",
      compilerOptions: { types: ["vitest/globals"] },
      include: ["src"],
    }),
  );
  await write("src/app.ts", "export function app() {}\n");
  await write(
    "src/app.test.ts",
    'import { app } from "./app";\nexpect(app());\n',
  );
  await request("index");
  read((store, call) => {
    assert.equal(
      ownerOf(store, "src/app.test.ts").project,
      "tsconfig.spec.json",
    );
    assert.equal(ownerOf(store, "src/app.test.ts").projects, undefined);
    const expect = target(call("src/app.test.ts", "expect"));
    assert.equal(expect.unit, "vitest");
    assert.equal(expect.symbol, "expect");
    // A file both project configs include is still analysed under both.
    assert.deepEqual(ownerOf(store, "src/app.ts").projects, [
      "tsconfig.build.json",
      "tsconfig.spec.json",
    ]);
    assert.equal(call("src/app.test.ts", "app").resolution, "resolved");
  });
});

test("two project configs that bind different test globals resolve to both, even beside a shared base", async () => {
  const { request, read, write } = await project();
  await testGlobals(write);
  await write(
    "tsconfig.base.json",
    JSON.stringify({ compilerOptions: { strict: true } }),
  );
  await write(
    "tsconfig.jest.json",
    JSON.stringify({
      extends: "./tsconfig.base.json",
      compilerOptions: { types: ["jest"] },
      include: ["src"],
    }),
  );
  await write(
    "tsconfig.vitest.json",
    JSON.stringify({
      extends: "./tsconfig.base.json",
      compilerOptions: { types: ["vitest/globals"] },
      include: ["src"],
    }),
  );
  await write("src/a.test.ts", "expect(1);\n");
  await request("index");
  read((store, call) => {
    assert.deepEqual(ownerOf(store, "src/a.test.ts").projects, [
      "tsconfig.jest.json",
      "tsconfig.vitest.json",
    ]);
    const expect = call("src/a.test.ts", "expect");
    // Each config is a build of the file: the link depends on both globals.
    assert.equal(expect.resolution, "resolved", JSON.stringify(expect));
    assert.ok(expect.libraries.length > 1, JSON.stringify(expect));
  });
});

test("a config extended by package name through an installed workspace link is read, in any folder; an absent one stays incomplete", async () => {
  const cases = {
    "workspace config package": {
      extendsName: "@scope/tsconfig/library.json",
      link: ["packages/app/node_modules/@scope/tsconfig", "../../../tsconfig"],
      files: {
        "packages/tsconfig/package.json": JSON.stringify({
          name: "@scope/tsconfig",
          version: "0.0.0",
        }),
        "packages/tsconfig/library.json": JSON.stringify({
          compilerOptions: { strict: true, types: [] },
        }),
      },
      complete: true,
    },
    // No pattern names the folder: the extends chain names the file.
    "workspace config package in any folder": {
      extendsName: "@scope/shared/library.json",
      link: ["packages/app/node_modules/@scope/shared", "../../../shared"],
      files: {
        "packages/shared/package.json": JSON.stringify({
          name: "@scope/shared",
          version: "0.0.0",
        }),
        "packages/shared/library.json": JSON.stringify({
          extends: "./options/base.json",
        }),
        "packages/shared/options/base.json": JSON.stringify({
          compilerOptions: { strict: true, types: [] },
        }),
      },
      complete: true,
    },
    "exports-mapped shared configs": {
      extendsName: "astro/tsconfigs/strict",
      link: ["packages/app/node_modules/astro", "../../astro"],
      files: {
        "packages/astro/package.json": JSON.stringify({
          name: "astro",
          version: "0.0.0",
          exports: { "./tsconfigs/*": "./tsconfigs/*.json" },
        }),
        "packages/astro/tsconfigs/base.json": JSON.stringify({
          compilerOptions: { types: [] },
        }),
        "packages/astro/tsconfigs/strict.json": JSON.stringify({
          extends: "./base.json",
          compilerOptions: { strict: true },
        }),
      },
      complete: true,
    },
    "absent package": {
      extendsName: "@scope/missing/library.json",
      files: {},
      complete: false,
    },
    // tsc reports 1005 and drops what it cannot parse: settings are missing.
    "workspace config package with a JSON syntax error": {
      extendsName: "@scope/tsconfig/library.json",
      link: ["packages/app/node_modules/@scope/tsconfig", "../../../tsconfig"],
      files: {
        "packages/tsconfig/package.json": JSON.stringify({
          name: "@scope/tsconfig",
          version: "0.0.0",
        }),
        "packages/tsconfig/library.json":
          '{ "compilerOptions": { "strict": true "types": [] } }',
      },
      complete: false,
    },
  };
  for (const [
    variant,
    { extendsName, link, files, complete },
  ] of Object.entries(cases)) {
    const { root, request, read, write } = await project();
    await write("node_modules/kit/package.json", manifest("kit", "1.0.0"));
    await write(
      "node_modules/kit/index.d.ts",
      "export interface Box { open(): void }\nexport declare const box: Box;\n",
    );
    for (const [path, text] of Object.entries(files)) await write(path, text);
    await write(
      "packages/app/tsconfig.json",
      JSON.stringify({ extends: extendsName, include: ["src"] }),
    );
    await write(
      "packages/app/src/a.ts",
      'import { box } from "kit";\nbox.open();\n',
    );
    if (link) {
      await mkdir(dirname(join(root, link[0])), { recursive: true });
      await symlink(link[1], join(root, link[0]));
    }
    await request("index");
    read((store, call) => {
      const file = graphStore.getFile(store, "packages/app/src/a.ts").result;
      const missing = file.diagnostics.some(({ message }) =>
        message.includes("node_modules is never captured"),
      );
      const open = call("packages/app/src/a.ts", "box.open");
      if (complete) {
        assert.equal(missing, false, variant);
        assert.equal(open.resolution, "library", variant);
        assert.equal(open.libraries[0].symbol, "Box.prototype.open", variant);
      } else {
        assert.equal(missing, true, variant);
        assert.equal(open.data.reason, "incomplete-config", variant);
      }
    });
  }
});
