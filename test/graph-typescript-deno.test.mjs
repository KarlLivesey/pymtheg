// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  indexProject,
  LanguageRegistry,
  SqliteGraphStore,
} from "../dist/graph/index.js";
import typescript from "../dist/graph/languages/typescript/index.js";

// C-69: Deno exclusions and the TypeScript configs that own excluded files.

const registry = () => new LanguageRegistry([typescript]);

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
    const store = new SqliteGraphStore(join(root, "..", `${copies}.sqlite`));
    stores.push(store);
    const reader = {
      root,
      store,
      report: await indexProject(root, registry(), store),
      write: (path, text) => write(root, path, text),
      remove: (path) => rm(join(root, path)),
      async reindex() {
        reader.report = await indexProject(root, registry(), store);
        return reader.report;
      },
      link(file, at, kind = "calls") {
        const text = store.getFile(file).text;
        const found = store
          .links()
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
          store.findSymbols().find((item) => item.id === link.targetId);
        return symbol
          ? `${symbol.file}#${symbol.identity}`
          : `${link.resolution}:${link.data?.reason ?? ""}`;
      },
      /** Every stored link outcome, for comparing an update with a cold index. */
      outcomes() {
        const symbols = new Map(
          store.findSymbols().map((item) => [item.id, item]),
        );
        return store
          .links()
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
    for (const store of stores) store.close();
    await rm(scratch, { recursive: true, force: true });
  }
}

const clean = (report) => {
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.analysisErrors, []);
  assert.deepEqual(report.resolutionErrors, []);
};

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

test("Deno package providers withhold a conflicting npm self-export", async () => {
  const name = "@trial/app";
  const written = name + "/helper";
  const provider = JSON.stringify({
    name,
    version: "1.0.0",
    exports: { "./helper": "./deno.ts" },
  });
  const files = {
    "deno.json": "{}",
    "package.json": JSON.stringify({
      name,
      exports: { "./helper": "./npm.ts" },
    }),
    "main.ts": user(written),
    "npm.ts": helper,
    "deno.ts": helper,
  };
  const withheld = "unresolved:deno-import-unverified";
  await workspace(files, async (graph, cold) => {
    assert.equal(graph.answer("main.ts", "helper"), "npm.ts#helper");
    const cases = {
      "root export": { "deno.json": provider },
      "alternate export": { "deno.jsonc": provider },
      "member export": {
        "deno.json": '{"workspace":["./member"]}',
        "member/deno.json": provider,
        "member/deno.ts": helper,
      },
      "local link": { "deno.json": '{"links":["../provider"]}' },
      // Deno 2.9.8 reads the deprecated "patch" as "links"
      // (evidence/c-82/package-provider-controls.sh).
      "local patch": { "deno.json": '{"patch":["../provider"]}' },
      "links with an empty patch": {
        "deno.json": '{"links":["../provider"],"patch":[]}',
      },
      // Deno uses the package here; the graph withholds conservatively.
      "patch with empty links": {
        "deno.json": '{"links":[],"patch":["../provider"]}',
      },
      "malformed patch": { "deno.json": '{"patch":"../provider"}' },
      "member patch": {
        "deno.json": '{"workspace":["./member"]}',
        "member/deno.json": '{"patch":["../../provider"]}',
      },
      "unreadable member": {
        "deno.json": '{"workspace":["./member"]}',
        "member/deno.json": "{",
      },
    };
    for (const [label, additions] of Object.entries(cases)) {
      const current = await cold({ ...files, ...additions });
      clean(current.report);
      assert.equal(current.answer("main.ts", "helper"), withheld, label);
    }
    const controls = [
      { name, links: [] },
      { name, patch: [] },
      { name, links: [], patch: [] },
      { name: "@trial/unrelated", exports: "./deno.ts" },
      { ...JSON.parse(provider), imports: { [written]: "./deno.ts" } },
    ];
    for (const [index, config] of controls.entries()) {
      const current = await cold({
        ...files,
        "deno.json": JSON.stringify(config),
      });
      const expected = index === 4 ? "deno.ts#helper" : "npm.ts#helper";
      assert.equal(current.answer("main.ts", "helper"), expected);
    }
    await graph.write("deno.json", provider);
    clean(await graph.reindex());
    assert.equal(graph.answer("main.ts", "helper"), withheld);
    const current = await cold({ ...files, "deno.json": provider });
    assert.deepEqual(graph.outcomes(), current.outcomes());
    await graph.write("deno.json", "{}");
    clean(await graph.reindex());
    assert.equal(graph.answer("main.ts", "helper"), "npm.ts#helper");
    // A warm edit that adds, then empties, a deprecated patch.
    for (const [config, expected] of [
      ['{"patch":["../provider"]}', withheld],
      ['{"patch":[]}', "npm.ts#helper"],
    ]) {
      await graph.write("deno.json", config);
      clean(await graph.reindex());
      assert.equal(graph.answer("main.ts", "helper"), expected, config);
      const fresh = await cold({ ...files, "deno.json": config });
      assert.deepEqual(graph.outcomes(), fresh.outcomes(), config);
    }
  });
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

test("the nearest Deno config and every named variant must exclude the file", async () => {
  await workspace(
    {
      "deno.json": JSON.stringify({
        workspace: ["./packages/*", "./variants", "./agreed"],
        exclude: ["packages/ai", "packages/sql"],
      }),
      // A nested config governs its directory; the root exclusion does not apply.
      "packages/ai/deno.json": "{}",
      "packages/ai/tsconfig.json": aliasConfig("@ai/helper", "./src/helper.ts"),
      "packages/ai/src/helper.ts": helper,
      "packages/ai/src/main.ts": user("@ai/helper"),
      // A nested config's own exclusion is relative to its directory.
      "packages/web/deno.json": JSON.stringify({ exclude: ["legacy"] }),
      "packages/web/tsconfig.json": aliasConfig(
        "@web/helper",
        "./src/helper.ts",
      ),
      "packages/web/src/helper.ts": helper,
      "packages/web/legacy/main.ts": user("@web/helper"),
      "packages/web/src/main.ts": user("@web/helper"),
      // A named variant that does not exclude the file disagrees with deno.json.
      "variants/deno.json": JSON.stringify({ exclude: ["node"] }),
      "variants/deno.browser.json": "{}",
      "variants/tsconfig.json": aliasConfig("@v/helper", "./helper.ts"),
      "variants/helper.ts": helper,
      "variants/node/main.ts": user("@v/helper"),
      "agreed/deno.json": JSON.stringify({ exclude: ["node"] }),
      "agreed/deno.browser.json": JSON.stringify({ exclude: ["./node/"] }),
      "agreed/tsconfig.json": aliasConfig("@v/helper", "./helper.ts"),
      "agreed/helper.ts": helper,
      "agreed/node/main.ts": user("@v/helper"),
    },
    async (graph) => {
      clean(graph.report);
      const expected = {
        "packages/ai/src/main.ts": "unresolved:deno-import-unverified",
        "packages/web/legacy/main.ts": "packages/web/src/helper.ts#helper",
        "packages/web/src/main.ts": "unresolved:deno-import-unverified",
        "variants/node/main.ts": "unresolved:deno-import-unverified",
        "agreed/node/main.ts": "agreed/helper.ts#helper",
      };
      for (const [file, answer] of Object.entries(expected))
        assert.equal(graph.answer(file, "helper"), answer, file);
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

// Deno 2.9.8 controls: evidence/c-69/deno-review-controls.sh. Scopes `/`,
// `file:///` and `./pkg/` apply to pkg/main.ts; `./other/` and remote
// scopes do not.
test("a scope that can apply to an excluded file withholds its import", async () => {
  const owned = {
    "pkg/tsconfig.json": aliasConfig("@trial/helper", "./helper.ts"),
    "pkg/helper.ts": helper,
    "pkg/main.ts": user("@trial/helper"),
    "other/helper.ts": helper,
  };
  const expected = {
    "/": "unresolved:deno-import-unverified",
    "file:///": "unresolved:deno-import-unverified",
    "pkg/": "unresolved:deno-import-unverified",
    "./pkg/": "unresolved:deno-import-unverified",
    "./other/": "pkg/helper.ts#helper",
    "https://example.test/": "pkg/helper.ts#helper",
  };
  for (const [scope, answer] of Object.entries(expected))
    await workspace(
      {
        "deno.json": JSON.stringify({
          scopes: { [scope]: { "@trial/helper": "./other/helper.ts" } },
          exclude: ["pkg"],
        }),
        ...owned,
      },
      async (graph) => {
        clean(graph.report);
        assert.equal(graph.answer("pkg/main.ts", "helper"), answer, scope);
      },
    );
});

test("a workspace root's map applies to a file its member excludes", async () => {
  for (const [key, answer] of [
    ["@trial/helper", "unresolved:deno-import-unverified"],
    ["@trial/other", "pkg/legacy/helper.ts#helper"],
  ])
    await workspace(
      {
        "deno.json": JSON.stringify({
          workspace: ["./pkg"],
          imports: { [key]: "./other/helper.ts" },
        }),
        "other/helper.ts": helper,
        "pkg/deno.json": JSON.stringify({ exclude: ["legacy"] }),
        "pkg/legacy/tsconfig.json": aliasConfig("@trial/helper", "./helper.ts"),
        "pkg/legacy/helper.ts": helper,
        "pkg/legacy/main.ts": user("@trial/helper"),
      },
      async (graph) => {
        clean(graph.report);
        assert.equal(graph.answer("pkg/legacy/main.ts", "helper"), answer, key);
      },
    );
});

test("a nested Deno exclusion needs evidence from each enclosing workspace", async () => {
  const tree = {
    "deno.json": "{}",
    "deno.browser.json": "{}",
    "packages/pkg/deno.json": JSON.stringify({ exclude: ["legacy"] }),
    "packages/pkg/tsconfig.json": aliasConfig("@trial/helper", "./helper.ts"),
    "packages/pkg/helper.ts": helper,
    "packages/pkg/legacy/main.ts": user("@trial/helper"),
    "other/deno.json": "{}",
    "other/main.ts": helper,
  };
  const from = "packages/pkg/legacy/main.ts";
  const unverified = "unresolved:deno-import-unverified";
  const target = "packages/pkg/helper.ts#helper";
  const explicit = { workspace: ["./packages/pkg"] };
  const cases = [
    [{}, {}, unverified],
    [{ workspace: [] }, { workspace: [] }, unverified],
    [{ workspace: ["./other"] }, { workspace: ["./other"] }, unverified],
    [explicit, {}, unverified],
    [explicit, explicit, target],
    [explicit, { workspace: ["./packages/*"] }, target],
    [explicit, { workspace: { members: ["packages/pkg/"] } }, target],
    [explicit, { exclude: ["packages/pkg/legacy"] }, target],
    [explicit, { workspace: ["./packages/pkg", "./packages/*"] }, unverified],
    [explicit, { workspace: ["./packages/pkg", "./unverified"] }, unverified],
  ];
  await workspace(tree, async (graph, index) => {
    for (const [root, variant, answer] of cases) {
      const config = JSON.stringify(root);
      const browser = JSON.stringify(variant);
      await graph.write("deno.json", config);
      await graph.write("deno.browser.json", browser);
      clean(await graph.reindex());
      assert.equal(
        graph.answer(from, "helper"),
        answer,
        config + " " + browser,
      );
      const cold = await index({
        ...tree,
        "deno.json": config,
        "deno.browser.json": browser,
      });
      clean(cold.report);
      assert.deepEqual(graph.outcomes(), cold.outcomes());
    }
  });
});

// Deno 2.9.8 started at a checkout root with no Deno config, or with only a
// package.json workspace, discovers the member's excluded file and rejects
// its alias (evidence/c-69/deno-workspace-members.mjs).
test("a nested Deno exclusion needs a checkout-root Deno config", async () => {
  const member = {
    "packages/pkg/deno.json": JSON.stringify({ exclude: ["legacy"] }),
    "packages/pkg/tsconfig.json": aliasConfig("@trial/helper", "./helper.ts"),
    "packages/pkg/helper.ts": helper,
    "packages/pkg/legacy/main.ts": user("@trial/helper"),
  };
  const from = "packages/pkg/legacy/main.ts";
  const unverified = "unresolved:deno-import-unverified";
  const target = "packages/pkg/helper.ts#helper";
  const workspaces = JSON.stringify({
    name: "root",
    private: true,
    workspaces: ["packages/*"],
  });
  for (const [label, root, answer] of [
    ["no root config", {}, unverified],
    [
      "root package.json workspaces",
      { "package.json": workspaces },
      unverified,
    ],
    ["empty root config", { "deno.json": "{}" }, unverified],
    [
      "root named variant only",
      {
        "deno.browser.json": JSON.stringify({ workspace: ["./packages/pkg"] }),
      },
      unverified,
    ],
    // Positive controls.
    [
      "root workspace",
      { "deno.json": JSON.stringify({ workspace: ["./packages/pkg"] }) },
      target,
    ],
    [
      "root exclusion",
      { "deno.json": JSON.stringify({ exclude: ["packages/pkg/legacy"] }) },
      target,
    ],
    [
      "root deno.jsonc workspace",
      { "deno.jsonc": JSON.stringify({ workspace: ["./packages/*"] }) },
      target,
    ],
  ])
    await workspace({ ...member, ...root }, async (graph) => {
      clean(graph.report);
      assert.equal(graph.answer(from, "helper"), answer, label);
    });
  // Adding and removing the root config matches a cold index.
  await workspace(member, async (graph, index) => {
    const rootConfig = JSON.stringify({ workspace: ["./packages/pkg"] });
    await graph.write("deno.json", rootConfig);
    clean(await graph.reindex());
    assert.equal(graph.answer(from, "helper"), target);
    const withRoot = await index({ ...member, "deno.json": rootConfig });
    assert.deepEqual(graph.outcomes(), withRoot.outcomes());
    await graph.remove("deno.json");
    clean(await graph.reindex());
    assert.equal(graph.answer(from, "helper"), unverified);
    const without = await index(member);
    assert.deepEqual(graph.outcomes(), without.outcomes());
  });
});

test("root discovery uses a member's default Deno config", async () => {
  const from = "packages/pkg/legacy/main.ts";
  const excluded = JSON.stringify({ exclude: ["legacy"] });
  const root = { workspace: ["./packages/*"] };
  const files = {
    "packages/pkg/deno.browser.json": excluded,
    "packages/pkg/tsconfig.json": aliasConfig("@trial/helper", "./helper.ts"),
    "packages/pkg/helper.ts": helper,
    [from]: user("@trial/helper"),
  };
  const open = "unresolved:deno-import-unverified";
  const target = "packages/pkg/helper.ts#helper";
  for (const [config, packageFiles, answer] of [
    [root, {}, open],
    [root, { "packages/pkg/package.json": '{"name":"pkg"}' }, open],
    [root, { "packages/pkg/deno.json": excluded }, target],
    [{ ...root, exclude: ["packages/pkg/legacy"] }, {}, target],
  ])
    await workspace(
      { ...files, ...packageFiles, "deno.json": JSON.stringify(config) },
      async (graph) => {
        clean(graph.report);
        assert.equal(graph.answer(from, "helper"), answer);
      },
    );
});

test("an explicitly selectable deno.jsonc can disagree with deno.json", async () => {
  const members = JSON.stringify({ workspace: ["./packages/*"] });
  const from = "packages/pkg/legacy/main.ts";
  const tree = {
    "deno.json": members,
    "deno.jsonc": "{}",
    "packages/pkg/deno.json": JSON.stringify({ exclude: ["legacy"] }),
    "packages/pkg/tsconfig.json": aliasConfig("@trial/helper", "./helper.ts"),
    "packages/pkg/helper.ts": helper,
    [from]: user("@trial/helper"),
  };
  await workspace(tree, async (graph, index) => {
    clean(graph.report);
    assert.equal(
      graph.answer(from, "helper"),
      "unresolved:deno-import-unverified",
    );
    await graph.write("deno.jsonc", members);
    clean(await graph.reindex());
    assert.equal(graph.answer(from, "helper"), "packages/pkg/helper.ts#helper");
    const cold = await index({ ...tree, "deno.jsonc": members });
    assert.deepEqual(graph.outcomes(), cold.outcomes());
  });
});

test("an unreadable workspace exclusion cannot prove a member's TypeScript route", async () => {
  const rootConfig = (exclude) =>
    JSON.stringify({ workspace: ["./pkg"], exclude });
  const tree = {
    "deno.json": rootConfig(),
    "pkg/deno.json": JSON.stringify({ exclude: ["legacy"] }),
    "pkg/legacy/tsconfig.json": aliasConfig("@trial/helper", "./helper.ts"),
    "pkg/legacy/helper.ts": helper,
    "pkg/legacy/main.ts": user("@trial/helper"),
  };
  const main = "pkg/legacy/main.ts";
  await workspace(tree, async (graph, index) => {
    clean(graph.report);
    assert.equal(graph.answer(main, "helper"), "pkg/legacy/helper.ts#helper");
    for (const exclude of [["https://"], ["ch**ter", "other"]]) {
      const config = rootConfig(exclude);
      await graph.write("deno.json", config);
      clean(await graph.reindex());
      assert.equal(
        graph.answer(main, "helper"),
        "unresolved:deno-import-unverified",
      );
      const cold = await index({ ...tree, "deno.json": config });
      clean(cold.report);
      assert.deepEqual(graph.outcomes(), cold.outcomes());
    }
    await graph.write("deno.json", rootConfig(["other"]));
    clean(await graph.reindex());
    assert.equal(graph.answer(main, "helper"), "pkg/legacy/helper.ts#helper");
  });
});

test("? in a Deno exclusion matches one code point", async () => {
  const files = {
    "pkg/tsconfig.json": aliasConfig("@trial/helper", "./helper.ts"),
    "pkg/helper.ts": helper,
    "pkg/ab.ts": user("@trial/helper"),
    "pkg/a.ts": user("@trial/helper"),
    "pkg/\u{1F600}.ts": user("@trial/helper"),
  };
  const owned = "pkg/helper.ts#helper";
  const unverified = "unresolved:deno-import-unverified";
  for (const [pattern, answers] of [
    [
      "pkg/??.ts",
      {
        "pkg/ab.ts": owned,
        "pkg/a.ts": unverified,
        "pkg/\u{1F600}.ts": unverified,
      },
    ],
    [
      "pkg/?.ts",
      { "pkg/ab.ts": unverified, "pkg/a.ts": owned, "pkg/\u{1F600}.ts": owned },
    ],
  ])
    await workspace(
      { "deno.json": JSON.stringify({ exclude: [pattern] }), ...files },
      async (graph) => {
        clean(graph.report);
        for (const [file, answer] of Object.entries(answers))
          assert.equal(
            graph.answer(file, "helper"),
            answer,
            `${pattern} ${file}`,
          );
      },
    );
});

// Deno 2.9.8 rejects an exclude list with `**` inside a segment
// (evidence/c-69/deno-exclude-audit.sh); whole-segment globs are accepted.
test("an exclude list that Deno rejects excludes nothing", async () => {
  const files = {
    "pkg/tsconfig.json": aliasConfig("@trial/helper", "./helper.ts"),
    "pkg/helper.ts": helper,
    "pkg/chapter/main.ts": user("@trial/helper"),
    "pkg/deep/main.ts": user("@trial/helper"),
  };
  const owned = "pkg/helper.ts#helper";
  const unverified = "unresolved:deno-import-unverified";
  for (const [exclude, chapter, deep] of [
    [["pkg/ch**ter"], unverified, unverified],
    [["pkg/ch**ter", "pkg/chapter"], unverified, unverified],
    [["pkg/***"], unverified, unverified],
    [["pkg/chapter", "!pkg/ch**ter"], unverified, unverified],
    // Positive controls: whole-segment and ordinary globs.
    [["pkg/ch*ter"], owned, unverified],
    [["pkg/**"], owned, owned],
    [["**/main.ts"], owned, owned],
    [["pkg/**/main.ts"], owned, owned],
    [["**/deep"], unverified, owned],
  ])
    await workspace(
      { "deno.json": JSON.stringify({ exclude }), ...files },
      async (graph) => {
        clean(graph.report);
        const label = JSON.stringify(exclude);
        assert.equal(
          graph.answer("pkg/chapter/main.ts", "helper"),
          chapter,
          label,
        );
        assert.equal(graph.answer("pkg/deep/main.ts", "helper"), deep, label);
      },
    );
});

// Deno 2.9.8 (evidence/c-69/deno-exclude-dots.sh): a doubled trailing
// slash leaves the file discovered, `https://` rejects the whole list,
// spaces are not trimmed, and a leading wildcard or `**` never matches a
// name starting with `.`.
test("exclusion entries outside the proven grammar or dot names keep Deno's route", async () => {
  const files = {
    // TypeScript's default include skips dot names; this config owns them.
    "pkg/tsconfig.json": JSON.stringify({
      compilerOptions: {
        module: "esnext",
        moduleResolution: "bundler",
        paths: { "@trial/helper": ["./helper.ts"] },
      },
      include: ["**/*.ts", ".setup.ts", ".hidden/*.ts"],
    }),
    "pkg/helper.ts": helper,
    "pkg/main.ts": user("@trial/helper"),
    "pkg/.setup.ts": user("@trial/helper"),
    "pkg/chapter/main.ts": user("@trial/helper"),
    "pkg/deep/main.ts": user("@trial/helper"),
    "pkg/.hidden/main.ts": user("@trial/helper"),
  };
  const owned = "pkg/helper.ts#helper";
  const deno = "unresolved:deno-import-unverified";
  const cases = [
    // The list cannot authorize an exclusion.
    [["pkg/chapter/*.ts//"], { "pkg/chapter/main.ts": deno }],
    [["pkg/chapter", "https://"], { "pkg/chapter/main.ts": deno }],
    [["pkg/chapter", "pkg/ch apter"], { "pkg/chapter/main.ts": deno }],
    [["pkg/chapter", "pkg/chapter "], { "pkg/chapter/main.ts": deno }],
    [["pkg/chapter", "pkg//deep"], { "pkg/chapter/main.ts": deno }],
    // Positive controls.
    [["pkg/chapter/*.ts/"], { "pkg/chapter/main.ts": owned }],
    [["pkg/chapter"], { "pkg/chapter/main.ts": owned }],
    // Wildcards and recursion do not reach dot names.
    [["pkg/*.ts"], { "pkg/main.ts": owned, "pkg/.setup.ts": deno }],
    [["pkg/.*.ts"], { "pkg/main.ts": deno, "pkg/.setup.ts": owned }],
    [["pkg/?setup.ts"], { "pkg/.setup.ts": deno }],
    [
      ["pkg/*/main.ts"],
      { "pkg/deep/main.ts": owned, "pkg/.hidden/main.ts": deno },
    ],
    [
      ["pkg/**/main.ts"],
      { "pkg/deep/main.ts": owned, "pkg/.hidden/main.ts": deno },
    ],
    [["**/main.ts"], { "pkg/main.ts": owned, "pkg/.hidden/main.ts": deno }],
    [
      ["pkg/.hidden/**"],
      { "pkg/.hidden/main.ts": owned, "pkg/deep/main.ts": deno },
    ],
    [["**/.hidden"], { "pkg/.hidden/main.ts": owned }],
    [["pkg"], { "pkg/.setup.ts": owned, "pkg/.hidden/main.ts": owned }],
  ];
  for (const [exclude, answers] of cases)
    await workspace(
      { "deno.json": JSON.stringify({ exclude }), ...files },
      async (graph) => {
        clean(graph.report);
        for (const [file, answer] of Object.entries(answers))
          assert.equal(
            graph.answer(file, "helper"),
            answer,
            `${JSON.stringify(exclude)} ${file}`,
          );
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
    const { "packages/ai/tsconfig.json": _, ...unowned } = base;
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
