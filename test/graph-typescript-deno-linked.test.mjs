// SPDX-License-Identifier: MIT
// C-99 (provisional): Deno's manual node_modules lookup for a linked
// workspace package. Expected answers follow Deno 2.9.8 controls in
// evidence/c-99/presence-controls.sh.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  checkDependencyInputs,
  DependencyInputs,
} from "../dist/graph/dependency-inputs.js";
import {
  indexProject,
  LanguageRegistry,
  SqliteGraphStore,
} from "../dist/graph/index.js";
import typescript from "../dist/graph/languages/typescript/index.js";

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

// ---------------------------------------------------------------------------
// The installed lookup.

test("the installed provider lookup gives present, absent and unverified answers", async () => {
  await scratch(async (base) => {
    const cases = [
      ["root link", {}, { state: "present", path: "libs/root" }],
      [
        "nearer link inside the checkout",
        { "app/node_modules/@trial/kit": { link: "../../../libs/closer" } },
        { state: "present", path: "libs/closer" },
      ],
      [
        "nearer link outside the checkout",
        { "app/node_modules/@trial/kit": { link: join(base, "outside") } },
        { state: "unverified", reason: "escapes-checkout" },
      ],
      [
        "nearer dangling link",
        { "app/node_modules/@trial/kit": { link: "../../../libs/missing" } },
        { state: "present", path: "libs/root" },
      ],
      [
        "nearer plain file",
        { "app/node_modules/@trial/kit": "x\n" },
        { state: "unverified", reason: "not-a-directory" },
      ],
      [
        "nearer directory without a manifest",
        { "app/node_modules/@trial/kit/index.ts": "x\n" },
        { state: "unverified", reason: "no-manifest" },
      ],
      [
        "nearer link loop",
        {
          "app/node_modules/@trial/kit": { link: "kit2" },
          "app/node_modules/@trial/kit2": { link: "kit" },
        },
        { state: "unverified", reason: "link-loop" },
      ],
    ];
    for (const [index, [label, extra, expected]] of cases.entries()) {
      const root = join(base, `lookup-${index}`);
      write(root, {
        ...under("libs/root", kit("root")),
        ...under("libs/closer", kit("closer")),
        "node_modules/@trial/kit": { link: "../../libs/root" },
        ...extra,
      });
      const inputs = new DependencyInputs(root, "typescript");
      assert.deepEqual(
        inputs.installedProvider("app", "@trial/kit"),
        expected,
        label,
      );
    }
  });
});

test("link text is followed physically, not lexically", async () => {
  await scratch(async (base) => {
    const root = join(base, "physical");
    write(root, {
      ...under("libs/root", kit("lexical")),
      ...under("libs/deep/root", kit("physical")),
      "libs/deep/inner/.keep": "",
      "libs/sym": { link: "deep/inner" },
      "libs/plain/.keep": "",
      "libs/deep/file.txt": "",
      "libs/file-link": { link: "deep/file.txt" },
      "node_modules/@trial/kit": { link: "../../libs/sym/../root" },
    });
    // Deno 2.9.8 runs libs/deep/root (parent-after-symlink).
    assert.deepEqual(
      new DependencyInputs(root, "typescript").installedProvider(
        ".",
        "@trial/kit",
      ),
      { state: "present", path: "libs/deep/root" },
    );
    unlinkSync(join(root, "node_modules/@trial/kit"));
    symlinkSync(
      "../../libs/missing/../root",
      join(root, "node_modules/@trial/kit"),
    );
    // Deno 2.9.8: "not a dependency" (parent-after-missing).
    assert.equal(
      new DependencyInputs(root, "typescript").installedProvider(
        ".",
        "@trial/kit",
      ).state,
      "unverified",
    );
    unlinkSync(join(root, "node_modules/@trial/kit"));
    symlinkSync(
      "../../libs/plain/../root",
      join(root, "node_modules/@trial/kit"),
    );
    assert.deepEqual(
      new DependencyInputs(root, "typescript").installedProvider(
        ".",
        "@trial/kit",
      ),
      { state: "present", path: "libs/root" },
    );
    const provider = join(root, "node_modules/@trial/kit");
    unlinkSync(provider);
    symlinkSync("../../libs/file-link/../root", provider);
    assert.throws(() => statSync(provider), { code: "ENOTDIR" });
    assert.equal(
      new DependencyInputs(root, "typescript").installedProvider(
        ".",
        "@trial/kit",
      ).state,
      "unverified",
    );
  });
});

test("a recorded provider lookup notices every change that moves Deno's answer", async () => {
  await scratch(async (base) => {
    const close = "app/node_modules/@trial/kit";
    const mutations = [
      [
        "nearer link outside the checkout",
        (root) => symlinkSync(join(base, "outside"), join(root, close)),
        true,
      ],
      [
        "nearer link inside the checkout",
        (root) => symlinkSync("../../../libs/closer", join(root, close)),
        true,
      ],
      [
        "nearer node_modules made an outside link",
        (root) => {
          rmSync(join(root, "app/node_modules"), { recursive: true });
          symlinkSync(join(base, "outside-nm"), join(root, "app/node_modules"));
        },
        true,
      ],
      [
        "root link retargeted outside",
        (root) => {
          unlinkSync(join(root, "node_modules/@trial/kit"));
          symlinkSync(
            join(base, "outside"),
            join(root, "node_modules/@trial/kit"),
          );
        },
        true,
      ],
      [
        "unrelated package added",
        (root) =>
          write(root, { "node_modules/@trial/other/package.json": "{}" }),
        false,
      ],
    ];
    write(base, { "outside-nm/@trial/kit": { link: join(base, "outside") } });
    for (const [index, [label, mutate, changes]] of mutations.entries()) {
      const root = join(base, `trace-${index}`);
      write(root, {
        ...under("libs/root", kit("root")),
        ...under("libs/closer", kit("closer")),
        "node_modules/@trial/kit": { link: "../../libs/root" },
        "app/node_modules/@trial/.keep": "",
      });
      const inputs = new DependencyInputs(root, "typescript");
      assert.equal(
        inputs.installedProvider("app", "@trial/kit").state,
        "present",
      );
      const records = inputs.records();
      assert.deepEqual(checkDependencyInputs(root, records).changed, [], label);
      mutate(root);
      assert.equal(
        checkDependencyInputs(root, records).changed.length > 0,
        changes,
        label,
      );
    }
  });
});

// ---------------------------------------------------------------------------
// The graph.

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
  const store = new SqliteGraphStore(
    join(root, "..", `${Math.random()}.sqlite`),
    "c99",
  );
  const report = await indexProject(root, registry(), store);
  return { store, report };
}
function answer(store, file, at) {
  const text = store.getFile(file).text;
  const links = store
    .links()
    .filter(
      (link) =>
        link.file === file &&
        link.kind === "calls" &&
        text.slice(link.range.start, link.range.end) === at,
    );
  assert.equal(links.length, 1, `${file} ${at}`);
  const symbol =
    links[0].targetId &&
    store.findSymbols().find((s) => s.id === links[0].targetId);
  return symbol
    ? `${symbol.file}#${symbol.identity}`
    : `${links[0].resolution}:${links[0].data?.reason ?? ""}`;
}
function outcomes(store) {
  const symbols = new Map(store.findSymbols().map((s) => [s.id, s]));
  return store
    .links()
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
        store.close();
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
      await indexProject(root, registry(), store);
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
      externalGraph.store.close();
      // external -> present: the nearer link is removed again.
      unlinkSync(close);
      await indexProject(root, registry(), store);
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
      presentGraph.store.close();
    } finally {
      store.close();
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
