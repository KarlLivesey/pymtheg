// SPDX-License-Identifier: MIT
// Deno import routes: a manual node_modules link to a workspace package
// (expected answers follow Deno 2.9.8 controls in
// evidence/c-99/presence-controls.sh), package aliases, scoped maps and
// dynamic imports through the captured specifier map.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  indexProject,
  LanguageRegistry,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import typescript from "../dist/graph/languages/typescript/index.js";
import { clean, project } from "./graph-typescript-fixture.mjs";
import * as graphStore from "../dist/graph/store.js";

const kit = (label) => ({
  "package.json": JSON.stringify({
    name: "@trial/kit",
    type: "module",
    exports: { ".": "./index.ts", "./helper": "./helper.ts" },
  }),
  "index.ts": `export function main() { return "${label}"; }\n`,
  "helper.ts": `export function helper() { return "${label}"; }\n`,
});

/** Writes a tree: a string is a file, `{ link }` a symlink. */
function write(root, tree) {
  for (const [path, value] of Object.entries(tree)) {
    const absolute = join(root, path);
    mkdirSync(dirname(absolute), { recursive: true });
    if (typeof value === "string") writeFileSync(absolute, value);
    else symlinkSync(value.link, absolute);
  }
}
const under = (prefix, files) =>
  Object.fromEntries(
    Object.entries(files).map(([path, text]) => [`${prefix}/${path}`, text]),
  );

async function scratch(run) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "pymtheg-c99-")));
  try {
    write(join(base, "outside"), kit("external"));
    await run(base);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}
const registry = () => new LanguageRegistry([typescript]);
const manual = { workspace: ["./packages/*"], nodeModulesDir: "manual" };
const appUser = `import { helper } from "@trial/kit/helper";
import { main } from "@trial/kit";
helper(); main();
`;
const baseTree = (deno = manual) => ({
  "deno.json": JSON.stringify(deno),
  "package.json": JSON.stringify({ name: "root", private: true }),
  "packages/app/package.json": JSON.stringify({
    name: "@trial/app",
    type: "module",
    exports: { "./*": "./src/*.ts" },
  }),
  "packages/app/src/main.ts": appUser,
  "packages/app/src/self.ts": `import { helper } from "@trial/app/helper";\nhelper();\n`,
  "packages/app/src/helper.ts": "export function helper() { return 1; }\n",
  ...under("packages/kit", kit("kit")),
  "node_modules/@trial/kit": { link: "../../packages/kit" },
});

async function graphOf(root) {
  const store = openSqliteGraphStore(
    join(root, "..", `${Math.random()}.sqlite`),
    "c99",
  );
  const report = await indexProject(
    root,
    registry(),
    graphStore.graphStorage(store),
  );
  return { store, report };
}
function answer(store, file, at) {
  const text = graphStore.getFile(store, file).text;
  const links = graphStore
    .links(store)
    .filter(
      (link) =>
        link.file === file &&
        link.kind === "calls" &&
        text.slice(link.range.start, link.range.end) === at,
    );
  assert.equal(links.length, 1, `${file} ${at}`);
  const symbol =
    links[0].targetId &&
    graphStore.findSymbols(store).find((s) => s.id === links[0].targetId);
  return symbol
    ? `${symbol.file}#${symbol.identity}`
    : `${links[0].resolution}:${links[0].data?.reason ?? ""}`;
}
function outcomes(store) {
  const symbols = new Map(graphStore.findSymbols(store).map((s) => [s.id, s]));
  return graphStore
    .links(store)
    .map((l) =>
      [
        l.file,
        l.range.start,
        l.kind,
        l.resolution,
        symbols.get(l.targetId)?.file ?? "",
        l.data?.reason ?? "",
      ].join("|"),
    )
    .sort();
}
const linked = {
  helper: "packages/kit/helper.ts#helper",
  main: "packages/kit/index.ts#main",
};
const unverified = "unresolved:deno-import-unverified";

test("a manual-mode link to a captured workspace package gives its string export", async () => {
  await scratch(async (base) => {
    const cases = [
      ["linked", {}, linked],
      [
        "no link (as source-only)",
        { "node_modules/@trial/kit": null },
        { helper: unverified, main: unverified },
      ],
      [
        "mode unset",
        { "deno.json": JSON.stringify({ workspace: ["./packages/*"] }) },
        { helper: unverified, main: unverified },
      ],
      [
        "mode auto",
        { "deno.json": JSON.stringify({ ...manual, nodeModulesDir: "auto" }) },
        { helper: unverified, main: unverified },
      ],
      [
        "member sets nodeModulesDir",
        {
          "packages/app/deno.json": JSON.stringify({
            nodeModulesDir: "manual",
          }),
        },
        { helper: unverified, main: unverified },
      ],
      [
        "Deno config named after the package",
        {
          "packages/kit/deno.json": JSON.stringify({
            name: "@trial/kit",
            exports: "./index.ts",
          }),
        },
        { helper: unverified, main: unverified },
      ],
      [
        "nearer link outside the checkout",
        {
          "packages/app/node_modules/@trial/kit": {
            link: join(base, "outside"),
          },
        },
        { helper: unverified, main: unverified },
      ],
      [
        "import map wins",
        {
          "deno.json": JSON.stringify({
            ...manual,
            imports: { "@trial/kit/helper": "./packages/app/src/helper.ts" },
          }),
        },
        { helper: "packages/app/src/helper.ts#helper", main: linked.main },
      ],
    ];
    for (const [index, [label, change, expected]] of cases.entries()) {
      const root = join(base, `graph-${index}`);
      const tree = { ...baseTree(), ...change };
      for (const [path, value] of Object.entries(tree))
        if (value === null) delete tree[path];
      write(root, tree);
      const { store, report } = await graphOf(root);
      try {
        assert.deepEqual(report.analysisErrors, [], label);
        for (const [name, target] of Object.entries(expected))
          assert.equal(
            answer(store, "packages/app/src/main.ts", name),
            target,
            `${label} ${name}`,
          );
        // The package's own self-export keeps its route.
        assert.equal(
          answer(store, "packages/app/src/self.ts", "helper"),
          "packages/app/src/helper.ts#helper",
          label,
        );
      } finally {
        graphStore.close(store);
      }
    }
  });
});

test("absent to external and external to present updates match a cold index", async () => {
  await scratch(async (base) => {
    const root = join(base, "warm");
    write(root, baseTree());
    const close = join(root, "packages/app/node_modules/@trial/kit");
    const { store } = await graphOf(root);
    const cold = async () => {
      const copy = join(base, `cold-${Math.random()}`);
      const tree = baseTree();
      write(copy, tree);
      return copy;
    };
    try {
      assert.equal(
        answer(store, "packages/app/src/main.ts", "helper"),
        linked.helper,
      );
      // absent -> external: a nearer link outside the checkout appears.
      mkdirSync(dirname(close), { recursive: true });
      symlinkSync(join(base, "outside"), close);
      await indexProject(root, registry(), graphStore.graphStorage(store));
      assert.equal(
        answer(store, "packages/app/src/main.ts", "helper"),
        unverified,
      );
      const external = await cold();
      mkdirSync(join(external, "packages/app/node_modules/@trial"), {
        recursive: true,
      });
      symlinkSync(
        join(base, "outside"),
        join(external, "packages/app/node_modules/@trial/kit"),
      );
      const externalGraph = await graphOf(external);
      assert.deepEqual(outcomes(store), outcomes(externalGraph.store));
      graphStore.close(externalGraph.store);
      // external -> present: the nearer link is removed again.
      unlinkSync(close);
      await indexProject(root, registry(), graphStore.graphStorage(store));
      assert.equal(
        answer(store, "packages/app/src/main.ts", "helper"),
        linked.helper,
      );
      const present = await cold();
      mkdirSync(join(present, "packages/app/node_modules/@trial"), {
        recursive: true,
      });
      const presentGraph = await graphOf(present);
      assert.deepEqual(outcomes(store), outcomes(presentGraph.store));
      graphStore.close(presentGraph.store);
    } finally {
      graphStore.close(store);
    }
  });
});

test("the linked route applies to checkout modules, not to an npm package's own files", async () => {
  const { denoImports } = await import(
    "../dist/graph/languages/typescript/deno.js"
  );
  const contexts = [
    {
      path: "deno.json",
      text: JSON.stringify(manual),
      status: "clean",
      hash: "",
      diagnostics: [],
    },
    {
      path: "packages/kit/package.json",
      text: kit("kit")["package.json"],
      status: "clean",
      hash: "",
      diagnostics: [],
    },
    {
      path: "packages/app/package.json",
      text: '{"name":"@trial/app"}',
      status: "clean",
      hash: "",
      diagnostics: [],
    },
  ];
  const manifests = new Map(
    contexts
      .filter((c) => c.path.endsWith("package.json"))
      .map((c) => [
        c.path.replace(/\/?package\.json$/, "") || ".",
        JSON.parse(c.text),
      ]),
  );
  const sources = new Set(["packages/kit/helper.ts", "packages/kit/index.ts"]);
  const deno = denoImports(contexts, () => false, {
    manifests,
    hasSource: (path) => sources.has(path),
    installedProvider: () => "packages/kit",
  });
  assert.equal(
    deno.selfExport("@trial/kit/helper", "packages/app/src/main.ts"),
    "packages/kit/helper.ts",
  );
  assert.equal(
    deno.selfExport(
      "@trial/kit/helper",
      "node_modules/.pnpm/lib@1/node_modules/lib/index.d.ts",
    ),
    undefined,
  );
  assert.equal(
    deno.selfExport(
      "@trial/kit/helper",
      "packages/app/node_modules/lib/index.d.ts",
    ),
    undefined,
  );
});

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

test("Deno package aliases and scoped maps select the actual registry or checkout file", async () => {
  await project(
    {
      // Hono runtime-tests/deno/deno.json uses this registry mapping.
      "deno/tsconfig.json":
        '{"compilerOptions":{"module":"esnext","allowImportingTsExtensions":false}}',
      "deno/deno.jsonc": `{
        // Deno expands inline package-root aliases to package subpaths.
        "imports": {
          "@std/assert": "jsr:@std/assert@^1.0.3",
          "fs": "node:fs",
          "helper": "./helper.ts",
          "remote": "https://example.test/mod.ts"
        },
        "scopes": { "./legacy/": { "@std/assert": "npm:assert@^2.0.0" } }
      }`,
      "deno/helper.ts": "export function here() {}",
      "deno/main.ts": `import { assertEquals as equal } from '@std/assert';
        import { assertRejects } from '@std/assert/assert-rejects';
        import * as fs from 'fs';
        import { here } from 'helper';
        import { go } from 'remote';
        import { fail } from 'unmapped';
        equal(1, 1); assertRejects(() => Promise.reject()); fs.readFileSync('x');
        here(); go(); fail();`,
      "deno/legacy/main.ts": `import { equal } from '@std/assert'; equal(1, 1);`,
      "separate/deno.json": '{"importMap":"./maps/import-map.json"}',
      "separate/maps/import-map.json":
        '{"imports":{"package/":"npm:@scope/other@2.0.0/"}}',
      "separate/main.ts": `import { load } from 'package/client'; load();`,
      "variants/deno.precompile.json":
        '{"imports":{"@std/assert":"jsr:@std/assert@^1.0.3","only":"node:fs"}}',
      "variants/deno.react-jsx.json":
        '{"imports":{"@std/assert":"jsr:@std/assert@^1.0.3","only":"npm:fs"}}',
      "variants/main.ts": `import { assertEquals } from '@std/assert';
        import { readFileSync } from 'only';
        assertEquals(1, 1); readFileSync('x');`,
      "uncaptured/deno.json": '{"importMap":"../unavailable.json"}',
      "uncaptured/main.ts": `import { load } from 'package'; load();`,
    },
    async (graph, report) => {
      clean(report);
      const call = (name) => graph.link("deno/main.ts", name, "calls");
      assert.deepEqual(libraryTarget(call("equal")), {
        ecosystem: "jsr",
        unit: "@std/assert",
        symbol: "assertEquals",
        evidence: "import-binding",
      });
      assert.equal(
        libraryTarget(call("assertRejects")).symbol,
        "assert-rejects:assertRejects",
      );
      assert.equal(libraryTarget(call("readFileSync")).ecosystem, "node");
      assert.equal(graph.target(call("here")), "deno/helper.ts#here");
      assert.equal(call("go").resolution, "unresolved");
      assert.equal(call("fail").resolution, "unresolved");
      assert.deepEqual(
        libraryTarget(graph.link("deno/legacy/main.ts", "equal", "calls")),
        {
          ecosystem: "npm",
          unit: "assert",
          symbol: "equal",
          evidence: "import-binding",
        },
      );
      assert.deepEqual(
        libraryTarget(graph.link("separate/main.ts", "load", "calls")),
        {
          ecosystem: "npm",
          unit: "@scope/other",
          symbol: "client:load",
          evidence: "import-binding",
        },
      );
      assert.equal(
        libraryTarget(graph.link("variants/main.ts", "assertEquals", "calls"))
          .ecosystem,
        "jsr",
      );
      assert.equal(
        graph.link("variants/main.ts", "readFileSync", "calls").resolution,
        "unresolved",
      );
      assert.equal(
        graph.link("uncaptured/main.ts", "load", "calls").resolution,
        "unresolved",
      );
    },
  );
});

test("deferred dynamic imports use the captured Deno specifier map", async () => {
  await project(
    {
      "deno.json": '{"imports":{"shim":"./dep.ts"}}',
      "main.ts": 'import.defer("shim").then(ns => ns.run());',
      "dep.ts": "export function run() {}",
    },
    (graph, report) => {
      clean(report);
      assert.deepEqual(report.failed, []);
      const imported = graph.link("main.ts", '"shim"', "imports");
      assert.equal(graph.target(imported)?.split("#")[0], "dep.ts");
    },
  );
});
