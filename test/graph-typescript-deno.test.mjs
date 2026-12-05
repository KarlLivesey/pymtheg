// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { indexProject, openSqliteGraphStore } from "../dist/graph/index.js";
import { clean, registry } from "./graph-typescript-fixture.mjs";
import * as graphStore from "../dist/graph/store.js";

// C-69: Deno exclusions and the TypeScript configs that own excluded files.

async function workspace(files, run) {
  const scratch = await mkdtemp(join(tmpdir(), "pymtheg-graph-deno-"));
  const stores = [];
  const write = async (root, path, text) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  };
  let copies = 0;
  /** Indexes `tree` in a new directory and store; returns a reader. */
  const index = async (tree) => {
    const root = join(scratch, `project-${copies++}`);
    await mkdir(root);
    for (const [path, text] of Object.entries(tree))
      await write(root, path, text);
    const store = openSqliteGraphStore(join(root, "..", `${copies}.sqlite`));
    stores.push(store);
    const reader = {
      root,
      store,
      report: await indexProject(
        root,
        registry(),
        graphStore.graphStorage(store),
      ),
      write: (path, text) => write(root, path, text),
      remove: (path) => rm(join(root, path)),
      async reindex() {
        reader.report = await indexProject(
          root,
          registry(),
          graphStore.graphStorage(store),
        );
        return reader.report;
      },
      link(file, at, kind = "calls") {
        const text = graphStore.getFile(store, file).text;
        const found = graphStore
          .links(store)
          .filter(
            (link) =>
              link.file === file &&
              link.kind === kind &&
              text.slice(link.range.start, link.range.end) === at,
          );
        assert.equal(found.length, 1, `one ${kind} at ${at} in ${file}`);
        return found[0];
      },
      /** "file#identity" of a link's definite target, or its reason. */
      answer(file, at, kind) {
        const link = reader.link(file, at, kind);
        const symbol =
          link.targetId &&
          graphStore
            .findSymbols(store)
            .find((item) => item.id === link.targetId);
        return symbol
          ? `${symbol.file}#${symbol.identity}`
          : `${link.resolution}:${link.data?.reason ?? ""}`;
      },
      /** Every stored link outcome, for comparing an update with a cold index. */
      outcomes() {
        const symbols = new Map(
          graphStore.findSymbols(store).map((item) => [item.id, item]),
        );
        return graphStore
          .links(store)
          .map((link) => {
            const target = symbols.get(link.targetId);
            return [
              link.file,
              link.range.start,
              link.range.end,
              link.kind,
              link.resolution,
              target ? `${target.file}#${target.identity}` : "",
              link.data?.reason ?? "",
            ].join("|");
          })
          .sort();
      },
    };
    return reader;
  };
  try {
    await run(await index(files), index);
  } finally {
    for (const store of stores) graphStore.close(store);
    await rm(scratch, { recursive: true, force: true });
  }
}

// The minimal Effect shape: a root Deno workspace config whose `exclude`
// lists packages that have their own TypeScript project configs.
const aliasConfig = (alias, path) =>
  JSON.stringify({
    compilerOptions: {
      module: "esnext",
      moduleResolution: "bundler",
      paths: { [alias]: [path] },
    },
  });
const helper = "export function helper() { return 1; }\n";
const user = (specifier) =>
  `import { helper } from '${specifier}';\nhelper();\n`;

test("Deno self-imports select only captured string exports", async () => {
  const packageJson = JSON.stringify({
    name: "@trial/app",
    exports: {
      ".": "./src/root.ts",
      "./*": "./src/*.ts",
      "./sub": "./src/exact.ts",
      "./private/*": null,
      "./*/index": null,
      "./conditional": { deno: "./src/exact.ts", default: "./src/sub.ts" },
      "./escape": "./../escape.ts",
      "./missing": "./src/missing.ts",
    },
  });
  const paths = {
    root: "@trial/app",
    exact: "@trial/app/sub",
    wildcard: "@trial/app/other",
    blocked: "@trial/app/private/value",
    indexBlocked: "@trial/app/other/index",
    conditional: "@trial/app/conditional",
    escape: "@trial/app/escape",
    missing: "@trial/app/missing",
    otherPackage: "@trial/app-extra/sub",
  };
  const imports = Object.entries(paths)
    .map(
      ([name, specifier]) =>
        "import { helper as " +
        name +
        " } from '" +
        specifier +
        "'; " +
        name +
        "();",
    )
    .join("\n");
  await workspace(
    {
      "deno.json": "{}",
      "escape.ts": helper,
      "app/package.json": packageJson,
      "app/tsconfig.json": JSON.stringify({
        compilerOptions: { moduleSuffixes: [".native", ""] },
      }),
      "app/deep/main.ts": imports,
      "app/deep/subpackage/package.json": '{"name":"different"}',
      "app/deep/subpackage/main.ts": user("@trial/app/sub"),
      "app/src/root.ts": helper,
      "app/src/exact.ts": helper,
      "app/src/exact.native.ts": helper,
      "app/src/sub.ts": helper,
      "app/src/other.ts": helper,
      "app/src/private/value.ts": helper,
      "app/src/other/index.ts": helper,
      "app/src/escape.ts": helper,
      "app/src/missing.tsx": helper,
    },
    async (graph) => {
      clean(graph.report);
      const from = "app/deep/main.ts";
      for (const [name, target] of [
        ["root", "root"],
        ["exact", "exact"],
        ["wildcard", "other"],
      ])
        assert.equal(
          graph.answer(from, name),
          "app/src/" + target + ".ts#helper",
        );
      for (const name of [
        "blocked",
        "indexBlocked",
        "conditional",
        "escape",
        "missing",
        "otherPackage",
      ])
        assert.equal(
          graph.answer(from, name),
          "unresolved:deno-import-unverified",
          name,
        );
      assert.equal(
        graph.answer("app/deep/subpackage/main.ts", "helper"),
        "unresolved:deno-import-unverified",
      );
    },
  );
});

test("Deno self-imports preserve map precedence and refresh when an export changes", async () => {
  const manifest = (target) =>
    JSON.stringify({
      name: "app",
      exports: { "./helper": target, "./blocked": "./one.ts" },
    });
  const tree = {
    "deno.json": JSON.stringify({
      scopes: { "./pkg/scoped/": { "app/helper": "./override.ts" } },
      imports: { "app/blocked": null },
      exclude: ["pkg/node"],
    }),
    "override.ts": helper,
    "pkg/package.json": manifest("./one.ts"),
    "pkg/one.ts": helper,
    "pkg/two.ts": helper,
    "pkg/main.ts": user("app/helper"),
    "pkg/node/tsconfig.json": aliasConfig("app/helper", "./helper.ts"),
    "pkg/node/helper.ts": helper,
    "pkg/node/main.ts": user("app/helper"),
    "pkg/blocked.ts": user("app/blocked"),
    "pkg/scoped/main.ts": user("app/helper"),
  };
  const from = "pkg/main.ts";
  await workspace(tree, async (graph, index) => {
    clean(graph.report);
    assert.equal(graph.answer(from, "helper"), "pkg/one.ts#helper");
    assert.equal(
      graph.answer("pkg/node/main.ts", "helper"),
      "pkg/node/helper.ts#helper",
    );
    assert.equal(
      graph.answer("pkg/scoped/main.ts", "helper"),
      "override.ts#helper",
    );
    assert.equal(
      graph.answer("pkg/blocked.ts", "helper"),
      "unresolved:deno-import-unverified",
    );
    for (const [target, answer] of [
      ["./two.ts", "pkg/two.ts#helper"],
      [null, "unresolved:deno-import-unverified"],
    ]) {
      const config = manifest(target);
      await graph.write("pkg/package.json", config);
      clean(await graph.reindex());
      assert.equal(graph.answer(from, "helper"), answer);
      const cold = await index({ ...tree, "pkg/package.json": config });
      clean(cold.report);
      assert.deepEqual(graph.outcomes(), cold.outcomes());
    }
  });
});

test("a Deno-excluded file owned by a TypeScript config takes that config's route", async () => {
  const denoConfig = (exclude) =>
    JSON.stringify({ workspace: ["./packages/*"], exclude });
  const tree = {
    "package.json": '{"name":"root","private":true}',
    "deno.json": denoConfig([
      "**/*.js",
      "**/vitest.*.ts",
      "packages/*/typetest/",
      "packages/ai",
    ]),
    // Excluded, owned by its tsconfig: the alias is the TypeScript route.
    "packages/ai/tsconfig.json": aliasConfig("@ai/helper", "./src/helper.ts"),
    "packages/ai/src/helper.ts": helper,
    "packages/ai/src/main.ts": user("@ai/helper"),
    // Not excluded, owned by its tsconfig: Deno's route stays unverified.
    "packages/core/tsconfig.json": aliasConfig(
      "@core/helper",
      "./src/helper.ts",
    ),
    "packages/core/src/helper.ts": helper,
    "packages/core/src/main.ts": user("@core/helper"),
    // Glob exclusions inside a package Deno otherwise includes.
    "packages/core/vitest.setup.ts": user("@core/helper"),
    "packages/core/typetest/main.ts": user("@core/helper"),
    // Excluded but owned by no config: no route proves the bare name.
    "loose/helper.ts": helper,
  };
  await workspace(tree, async (graph) => {
    clean(graph.report);
    assert.equal(
      graph.answer("packages/ai/src/main.ts", "helper"),
      "packages/ai/src/helper.ts#helper",
    );
    assert.equal(
      graph.answer("packages/core/src/main.ts", "helper"),
      "unresolved:deno-import-unverified",
    );
    for (const file of [
      "packages/core/vitest.setup.ts",
      "packages/core/typetest/main.ts",
    ])
      assert.equal(
        graph.answer(file, "helper"),
        "packages/core/src/helper.ts#helper",
      );
  });
  // An excluded file that no TypeScript config owns keeps Deno's route.
  await workspace(
    {
      "deno.json": denoConfig(["scripts/"]),
      "tsconfig.json": JSON.stringify({
        compilerOptions: { paths: { "@x/helper": ["./src/helper.ts"] } },
        include: ["src"],
      }),
      "src/helper.ts": helper,
      "scripts/main.ts": user("@x/helper"),
    },
    async (graph) => {
      clean(graph.report);
      assert.equal(
        graph.answer("scripts/main.ts", "helper"),
        "unresolved:deno-import-unverified",
      );
    },
  );
});

test("Deno exclusions that cannot be read exactly exclude nothing", async () => {
  const package_ = {
    "packages/ai/tsconfig.json": aliasConfig("@ai/helper", "./src/helper.ts"),
    "packages/ai/src/helper.ts": helper,
    "packages/ai/src/main.ts": user("@ai/helper"),
  };
  for (const deno of [
    // A negated entry can include the file again.
    { exclude: ["packages/", "!packages/ai/src/main.ts"] },
    // Pattern forms this rule does not interpret.
    { exclude: ["packages/{ai,sql}", "packages/[a]i"] },
    // Paths outside the config directory and non-string entries.
    { exclude: ["../packages/ai", "/packages/ai", 7] },
    { exclude: "packages/ai" },
  ])
    await workspace(
      { "deno.json": JSON.stringify(deno), ...package_ },
      async (graph) => {
        clean(graph.report);
        assert.equal(
          graph.answer("packages/ai/src/main.ts", "helper"),
          "unresolved:deno-import-unverified",
          JSON.stringify(deno),
        );
      },
    );
});

test("a Deno binding for an excluded file's import is withheld as a disagreement", async () => {
  await workspace(
    {
      "deno.json": JSON.stringify({
        imports: {
          "@ai/helper": "./other/helper.ts",
          "@std/assert": "jsr:@std/assert@^1.0.3",
        },
        scopes: {
          "./packages/ai/scoped/": { "@ai/scoped": "./other/helper.ts" },
        },
        exclude: ["packages/ai"],
      }),
      "other/helper.ts": helper,
      "packages/ai/tsconfig.json": JSON.stringify({
        compilerOptions: {
          paths: {
            "@ai/helper": ["./src/helper.ts"],
            "@ai/scoped": ["./src/helper.ts"],
          },
        },
      }),
      "packages/ai/src/helper.ts": helper,
      "packages/ai/src/main.ts": `import { helper } from '@ai/helper';
        import { assertEquals } from '@std/assert';
        import { helper as local } from './helper.ts';
        helper(); assertEquals(1, 1); local();`,
      "packages/ai/scoped/main.ts": user("@ai/scoped"),
      // Deno's own files keep the Deno binding.
      "main.ts": user("@ai/helper"),
    },
    async (graph) => {
      clean(graph.report);
      const main = "packages/ai/src/main.ts";
      assert.equal(
        graph.answer(main, "helper"),
        "unresolved:deno-import-unverified",
      );
      assert.equal(
        graph.answer(main, "assertEquals"),
        "unresolved:deno-import-unverified",
      );
      assert.equal(
        graph.answer(main, "local"),
        `${dirname(main)}/helper.ts#helper`,
      );
      assert.equal(
        graph.answer("packages/ai/scoped/main.ts", "helper"),
        "unresolved:deno-import-unverified",
      );
      assert.equal(graph.answer("main.ts", "helper"), "other/helper.ts#helper");
    },
  );
});

test("an update that moves the Deno or TypeScript boundary matches a cold index", async () => {
  const base = {
    "deno.json": JSON.stringify({ exclude: ["scripts/"] }),
    "packages/ai/tsconfig.json": aliasConfig("@ai/helper", "./src/helper.ts"),
    "packages/ai/src/helper.ts": helper,
    "packages/ai/src/main.ts": user("@ai/helper"),
  };
  const excluded = JSON.stringify({ exclude: ["scripts/", "packages/ai"] });
  await workspace(base, async (graph, index) => {
    clean(graph.report);
    const file = "packages/ai/src/main.ts";
    // The analysis path the module reported for the update.
    const check = async (tree, answer, path) => {
      const report = await graph.reindex();
      clean(report);
      assert.deepEqual(
        report.analysisPaths?.map((note) => note.path),
        [path],
        JSON.stringify(report.analysisPaths),
      );
      assert.equal(graph.answer(file, "helper"), answer);
      const cold = await index(tree);
      clean(cold.report);
      assert.deepEqual(graph.outcomes(), cold.outcomes());
    };
    assert.equal(
      graph.answer(file, "helper"),
      "unresolved:deno-import-unverified",
    );
    // The Deno config starts excluding the package.
    await graph.write("deno.json", excluded);
    await check(
      { ...base, "deno.json": excluded },
      "packages/ai/src/helper.ts#helper",
      "full",
    );
    // A one-file edit inside the excluded package keeps the route.
    const edited = user("@ai/helper") + "// edited\n";
    await graph.write(file, edited);
    await check(
      { ...base, "deno.json": excluded, [file]: edited },
      "packages/ai/src/helper.ts#helper",
      "scoped",
    );
    // The package loses its TypeScript config: no config owns the file.
    await graph.remove("packages/ai/tsconfig.json");
    const unowned = { ...base };
    delete unowned["packages/ai/tsconfig.json"];
    await check(
      { ...unowned, "deno.json": excluded, [file]: edited },
      "unresolved:deno-import-unverified",
      "full",
    );
    // The TypeScript config returns and the exclusion is dropped again.
    await graph.write(
      "packages/ai/tsconfig.json",
      base["packages/ai/tsconfig.json"],
    );
    await graph.write("deno.json", base["deno.json"]);
    await check(
      { ...base, [file]: edited },
      "unresolved:deno-import-unverified",
      "full",
    );
  });
});
