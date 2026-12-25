// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { project, clean } from "./graph-typescript-fixture.ts";

const libraryTarget = (link) => {
  assert.equal(
    link.resolution,
    "library",
    `${link.targetName} ${JSON.stringify(link.data)}`,
  );
  assert.equal(link.libraries.length, 1);
  const target = { ...link.libraries[0] };
  delete target.id;
  return target;
};

test("workspace packages resolve to project source; an undeclared package directory does not", async () => {
  await project(
    {
      "package.json": JSON.stringify({
        name: "@w/core",
        private: true,
        workspaces: ["packages/*"],
      }),
      "packages/core/package.json": JSON.stringify({
        name: "@w/core",
        main: "./index.ts",
      }),
      "packages/core/index.ts": "export function core() {}\n",
      "loose/package.json": JSON.stringify({
        name: "@w/loose",
        main: "./index.ts",
      }),
      "loose/index.ts": "export function loose() {}\n",
      "packages/app/index.ts":
        'import { core } from "@w/core";\nimport { loose } from "@w/loose";\ncore();\nloose();\n',
    },
    async (graph, report) => {
      clean(report);
      assert.equal(
        graph.target(graph.link("packages/app/index.ts", "core", "calls")),
        "packages/core/index.ts#core",
      );
      const loose = graph.link("packages/app/index.ts", '"@w/loose"');
      assert.equal(loose.resolution, "unresolved");
      assert.equal(loose.data.reason, "external-package");
    },
  );
});

test("pnpm subpath exports and checkout path dependencies use TypeScript's resolution mode", async () => {
  const exports = {
    "./devHome": { import: "./src/devHome.ts", require: "./dist/devHome.cjs" },
    "./missing": "./dist/missing.js",
  };
  await project(
    {
      "package.json": JSON.stringify({ packageManager: "pnpm@10.0.0" }),
      "pnpm-workspace.yaml":
        "packages:\n  - 'apps/*'\n  - 'packages/**'\n  - '!packages/excluded'\n",
      "tsconfig.json": JSON.stringify({
        compilerOptions: { module: "NodeNext" },
      }),
      "apps/server/package.json": JSON.stringify({
        type: "module",
        dependencies: {
          "@t3tools/shared": "workspace:*",
          "@pkg/linked": "link:../../loose",
          "@pkg/file": "file:../../loose",
          "@pkg/excluded": "workspace:*",
          "external-package": "^1",
        },
      }),
      "apps/server/migrate-dev-db.ts": [
        'import { resolveWorktreeT3Home } from "@t3tools/shared/devHome";',
        'import { resolveHome } from "@t3tools/shared/missing";',
        'import { linked } from "@pkg/linked";',
        'import { linked as localFile } from "@pkg/file";',
        'import { plugin, load } from "@t3tools/shared/devHome";',
        'import "@pkg/excluded";',
        'import "external-package";',
        "resolveWorktreeT3Home(); resolveHome(); linked(); localFile(); plugin.run();",
        "const alias = plugin; alias.run();",
        "const made = load(); made.run(); made.callback();",
      ].join("\n"),
      "apps/server/require.cts":
        'import shared = require("@t3tools/shared/devHome"); shared.resolveWorktreeT3Home();',
      "packages/nested/shared/package.json": JSON.stringify({
        name: "@t3tools/shared",
        type: "module",
        scripts: { build: "tsc" },
        exports,
      }),
      "packages/nested/shared/tsconfig.json": JSON.stringify({
        compilerOptions: { outDir: "dist", rootDir: "src", declaration: true },
      }),
      "packages/nested/shared/src/devHome.ts": [
        "export function resolveWorktreeT3Home() {}",
        "interface Plugin { run(): void; get callback(): () => void }",
        "export function load(): Plugin { return { run() {}, callback() {} }; }",
        "export const plugin: Plugin = load();",
      ].join("\n"),
      "packages/nested/shared/src/missing.ts":
        "export function resolveHome() {}",
      "packages/excluded/package.json": JSON.stringify({
        name: "@pkg/excluded",
        main: "./index.ts",
      }),
      "packages/excluded/index.ts": "export function excluded() {}",
      "loose/package.json": JSON.stringify({
        name: "loose",
        type: "module",
        exports: { ".": "./index.js" },
      }),
      "loose/index.js": "export function linked() {}",
    },
    async (graph, report) => {
      clean(report);
      const file = "apps/server/migrate-dev-db.ts";
      assert.equal(
        graph.target(graph.link(file, "resolveWorktreeT3Home", "calls")),
        "packages/nested/shared/src/devHome.ts#resolveWorktreeT3Home",
      );
      assert.equal(
        graph.target(graph.link(file, "linked", "calls")),
        "loose/index.js#linked",
      );
      assert.equal(
        graph.target(graph.link(file, "localFile", "calls")),
        "loose/index.js#linked",
      );
      const members = graph.links(file, "run", "calls");
      assert.equal(members.length, 3);
      for (const member of [
        ...members,
        graph.link(file, "callback", "calls"),
      ]) {
        assert.equal(
          graph.target(member),
          `packages/nested/shared/src/devHome.ts#Plugin.${member.targetName.split(".").at(-1)}`,
        );
      }
      for (const name of ['"@t3tools/shared/missing"', "resolveHome"]) {
        const link = graph.link(
          file,
          name,
          name.startsWith('"') ? "imports" : "calls",
        );
        assert.equal(link.resolution, "resolved");
        assert.deepEqual(link.data.unbuiltEntry, {
          proof: "tsconfig-emit",
          build: "packages/nested/shared/package.json",
          config: "packages/nested/shared/tsconfig.json",
          output: "packages/nested/shared/dist/missing.d.ts",
          source: "packages/nested/shared/src/missing.ts",
        });
      }
      assert.equal(
        graph.link(file, '"@pkg/excluded"', "imports").data.reason,
        "external-package",
      );
      assert.deepEqual(
        libraryTarget(graph.link(file, '"external-package"', "imports")),
        {
          ecosystem: "npm",
          unit: "external-package",
          evidence: "import-path",
        },
      );
      const require = graph.link(
        "apps/server/require.cts",
        '"@t3tools/shared/devHome"',
        "imports",
      );
      // The package's build is plain tsc, which emits no `.d.cts`: the
      // compiler decides, and no C-46 convention applies.
      assert.equal(require.resolution, "unresolved");
      assert.equal(require.data.reason, "workspace-build-output-missing");
    },
  );
});

test("Yarn Plug'n'Play workspace access follows declared dependencies", async () => {
  await project(
    {
      "package.json": JSON.stringify({
        packageManager: "yarn@4.0.0",
        workspaces: ["packages/*"],
      }),
      "packages/app/package.json": JSON.stringify({
        name: "app",
        dependencies: { declared: "workspace:*" },
      }),
      "packages/app/use.ts": [
        'import { run } from "declared";',
        'import { phantom } from "undeclared";',
        "run(); phantom();",
      ].join("\n"),
      "packages/declared/package.json": JSON.stringify({
        name: "declared",
        main: "./index.ts",
      }),
      "packages/declared/index.ts": "export function run() {}",
      "packages/undeclared/package.json": JSON.stringify({
        name: "undeclared",
        main: "./index.ts",
      }),
      "packages/undeclared/index.ts": "export function phantom() {}",
    },
    async (graph, report) => {
      clean(report);
      const use = "packages/app/use.ts";
      assert.equal(
        graph.target(graph.link(use, "run", "calls")),
        "packages/declared/index.ts#run",
      );
      assert.equal(
        graph.link(use, "phantom", "calls").resolution,
        "unresolved",
      );
    },
  );
});

test("a TypeScript project reference can redirect a missing workspace declaration to its source", async () => {
  await project(
    {
      "package.json": JSON.stringify({
        workspaces: ["packages/*"],
        type: "module",
        scripts: { build: "tsc -b" },
      }),
      "tsconfig.json":
        '{"files":[],"references":[{"path":"./packages/library"}]}',
      "packages/library/package.json": JSON.stringify({
        name: "library",
        type: "module",
        exports: "./dist/index.js",
      }),
      "packages/library/tsconfig.json": JSON.stringify({
        compilerOptions: {
          composite: true,
          module: "NodeNext",
          rootDir: "src",
          outDir: "dist",
        },
        include: ["src"],
      }),
      "packages/library/src/index.ts": "export function helper() {}",
      "packages/app/tsconfig.json": JSON.stringify({
        compilerOptions: { module: "NodeNext" },
        references: [{ path: "../library" }],
      }),
      "packages/app/index.ts": 'import { helper } from "library"; helper();',
    },
    async (graph, report) => {
      clean(report);
      const call = graph.link("packages/app/index.ts", "helper", "calls");
      assert.equal(graph.target(call), "packages/library/src/index.ts#helper");
      assert.deepEqual(call.data.unbuiltEntry, {
        proof: "project-reference",
        build: "package.json",
        config: "packages/library/tsconfig.json",
        output: "packages/library/dist/index.d.ts",
        source: "packages/library/src/index.ts",
      });
    },
  );
});

test("workspace and relative imports retain the same declaration targets for calls", async () => {
  const calls = [
    "declared();",
    "plugin.run();",
    "const alias = plugin; alias.run();",
    "const made = make(); made.run();",
    "made.callback();",
  ];
  await project(
    {
      "package.json": JSON.stringify({
        type: "module",
        workspaces: ["packages/*"],
      }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: { module: "NodeNext" },
      }),
      "packages/api/package.json": JSON.stringify({
        name: "demo-api",
        type: "module",
        exports: { types: "./api.d.ts", default: "./runtime.js" },
      }),
      "packages/api/api.d.ts": [
        "export interface Plugin { run(): void; get callback(): () => void; }",
        "export declare function declared(): void;",
        "export declare const plugin: Plugin;",
        "export declare function make(): Plugin;",
      ].join("\n"),
      "packages/api/runtime.js": "export function declared() {}",
      "use.ts": [
        'import { declared, plugin, make } from "demo-api";',
        ...calls,
      ].join("\n"),
      "relative.ts": [
        'import { declared, plugin, make } from "./packages/api/api.js";',
        ...calls,
      ].join("\n"),
    },
    async (graph, report) => {
      clean(report);
      assert.equal(
        graph.target(graph.link("use.ts", "declared", "imports")),
        "packages/api/api.d.ts#declared",
      );
      for (const file of ["use.ts", "relative.ts"]) {
        for (const [name, identity] of [
          ["declared", "declared"],
          ["run", "Plugin.run"],
          ["make", "make"],
          ["callback", "Plugin.callback"],
        ]) {
          const found = graph.links(file, name, "calls");
          assert.equal(found.length, name === "run" ? 3 : 1);
          for (const call of found)
            assert.equal(
              graph.target(call),
              `packages/api/api.d.ts#${identity}`,
            );
        }
      }
    },
  );
});

for (const [module, moduleResolution, extension, type, bindsDirectory] of [
  ["CommonJS", "Node10", "ts", "commonjs", true],
  ["Node16", "Node16", "cts", "module", true],
  ["Node16", "Node16", "ts", "module", false],
  ["NodeNext", "NodeNext", "ts", "commonjs", true],
  ["NodeNext", "NodeNext", "mts", "commonjs", false],
  ["ESNext", "Bundler", "ts", "module", true],
]) {
  test(`directory imports follow ${moduleResolution} in a ${extension} file in a ${type} package`, async () => {
    // tRPC's client tests reach the public entry with ".."; its
    // unstable-handles tests also use "." to reach their own entry.
    const source = `src/__tests__/resource.${extension}`;
    const imports = [
      [".", "here", "src/__tests__/index.ts"],
      ["..", "parent", "src/index.ts"],
      ["./", "here", "src/__tests__/index.ts"],
      ["../", "parent", "src/index.ts"],
      ["../jsx/", "component", "src/jsx/index.tsx"],
      ["../decl", "declared", "src/decl/index.d.ts"],
      ["../typed/", "typed", "src/typed/public.d.ts"],
      ["../routed", "routed", "src/routed-entry.d.ts"],
      ["./overlay", "overlaid", "src/__tests__/overlay/overlay.ts"],
    ];
    await project(
      {
        "package.json": JSON.stringify({ type }),
        "tsconfig.json": JSON.stringify({
          compilerOptions: {
            module,
            moduleResolution,
            jsx: "preserve",
            rootDirs: ["src/__tests__", "src/__tests__/overlay"],
          },
        }),
        [source]: imports
          .flatMap(([specifier, name], index) => [
            `import { ${name} as use${index} } from "${specifier}";`,
            `use${index}();`,
          ])
          .concat(
            'import "../empty/";',
            'import { parent as plain } from "../index";\nplain();',
          )
          .join("\n"),
        "src/index.ts": "export function parent() {}",
        "src/__tests__/index.ts": "export function here() {}",
        "src/jsx/index.tsx": "export function component() { return <div />; }",
        "src/decl/index.d.ts": "export declare function declared(): void;",
        "src/typed/package.json": JSON.stringify({ types: "./public.d.ts" }),
        "src/typed/public.d.ts": "export declare function typed(): void;",
        "src/routed/package.json": JSON.stringify({
          types: "../routed-entry.d.ts",
        }),
        "src/routed-entry.d.ts": "export declare function routed(): void;",
        "src/__tests__/overlay/package.json": JSON.stringify({
          types: "./overlay.ts",
        }),
        "src/__tests__/overlay/overlay.ts": "export function overlaid() {}",
        "src/empty/package.json": "{}",
      },
      async (graph, report) => {
        clean(report);
        for (const [index, [specifier, name, target]] of imports.entries()) {
          const entry = graph.link(
            source,
            JSON.stringify(specifier),
            "imports",
          );
          const call = graph.link(source, `use${index}`, "calls");
          if (bindsDirectory) {
            assert.equal(graph.target(entry), `${target}#${target}`);
            assert.equal(graph.target(call), `${target}#${name}`);
          } else {
            assert.equal(entry.resolution, "unresolved");
            assert.equal(
              entry.data.reason,
              "directory-import-not-allowed-in-esm",
            );
            assert.equal(call.resolution, "unresolved");
          }
        }
        assert.equal(
          graph.link(source, '"../empty/"', "imports").data.reason,
          "missing-module",
        );
        // A file without its extension: Node refuses it, a test runner not.
        const call = graph.link(source, "plain", "calls");
        assert.equal(graph.target(call), "src/index.ts#parent");
        assert.equal(call.data.assumes, undefined);
        assert.deepEqual(
          graph.link(source, '"../index"', "imports").data.assumes,
          bindsDirectory ? undefined : ["import-written-without-extension"],
        );
      },
    );
  });
}

test("Turborepo-style workspaces with identical package IDs keep their own imports", async () => {
  const files = {};
  for (const [workspace, declaration] of [
    ["basic", "export function basicOnly() { return 'longer package body'; }"],
    ["with-yarn", "export const own = 1;"],
  ]) {
    const root = `examples/${workspace}`;
    files[`${root}/package.json`] = JSON.stringify({
      workspaces: ["apps/*", "packages/*"],
    });
    files[`${root}/apps/web/package.json`] = JSON.stringify({
      dependencies: { "@repo/eslint-config": "workspace:*" },
    });
    files[`${root}/packages/eslint-config/package.json`] = JSON.stringify({
      name: "@repo/eslint-config",
      version: "0.0.0",
      exports: { "./next": "./next.js" },
    });
    files[`${root}/packages/eslint-config/next.js`] = declaration;
    const name = workspace === "basic" ? "basicOnly" : "own";
    files[`${root}/apps/web/eslint.config.js`] =
      `import { ${name} } from "@repo/eslint-config/next"; export default ${name};`;
  }
  files["examples/with-yarn/packages/other/package.json"] = JSON.stringify({
    name: "@repo/eslint-config",
    version: "0.0.0",
    exports: { "./next": "./next.js" },
  });
  files["examples/with-yarn/packages/other/next.js"] = "export const own = 2;";
  files["examples/with-yarn/apps/web/eslint.config.js"] = [
    'import { own as unselected } from "@repo/eslint-config/next";',
    'import { own } from "../../packages/eslint-config/next.js";',
    "export default [own, unselected];",
  ].join("\n");
  // A separate importer has an explicit route to the short copy, while the
  // ordinary name is shared by two members of the same workspace.
  files["examples/with-yarn/apps/explicit/package.json"] = JSON.stringify({
    dependencies: {
      "@repo/eslint-config": "workspace:../../packages/eslint-config",
    },
  });
  files["examples/with-yarn/apps/explicit/eslint.config.js"] =
    'import { own } from "@repo/eslint-config/next"; export default own;';
  await project(files, async (graph, report) => {
    clean(report);
    assert.deepEqual(report.failed, []);
    for (const [workspace, app, name] of [
      ["basic", "web", "basicOnly"],
      ["with-yarn", "explicit", "own"],
    ]) {
      const root = `examples/${workspace}`;
      const source = `${root}/apps/${app}/eslint.config.js`;
      const entry = `${root}/packages/eslint-config/next.js`;
      assert.equal(
        graph.target(
          graph.link(source, '"@repo/eslint-config/next"', "imports"),
        ),
        `${entry}#${entry}`,
      );
      assert.equal(
        graph.target(graph.link(source, name, "imports")),
        `${entry}#${name}`,
      );
    }
    assert.equal(
      graph.link(
        "examples/with-yarn/apps/web/eslint.config.js",
        '"@repo/eslint-config/next"',
        "imports",
      ).resolution,
      "unresolved",
    );
  });
});
