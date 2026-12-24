// SPDX-License-Identifier: MIT
// C-22: after every edit, an incremental re-index must leave the store
// identical, row for row, to a cold index of the edited tree (same project
// id, since ids hash it): files and results, symbols, links with targets and
// reasons, candidates, library targets, context files and failure markers.
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { executeGraph } from "../dist/graph/commands.js";
import { indexProject, openSqliteGraphStore } from "../dist/graph/index.js";
import { storagePath } from "../dist/storage/local.js";
import { compareRows, storeRows } from "../scripts/reindex/dump.ts";
import { graphWork } from "../dist/graph/work.js";
import * as graphStore from "../dist/graph/store.js";

import {
  equalAfterEveryStep,
  registry,
  targetFile,
} from "./reindex-equality-harness.ts";

const rustA = `pub fn hello() -> u32 {
    1
}

pub struct T;

impl T {
    pub fn size(&self) -> u32 {
        2
    }
}
`;
const rustB = `use crate::a::*;

pub fn use_it() -> u32 {
    let t = T;
    hello() + t.size() + extra()
}
`;

test("Rust: incremental re-index equals a cold index after every kind of edit", async () => {
  const steps = [
    {
      name: "comment-only edit",
      edit: (t) => t.write("src/a.rs", rustA + "\n// trailing comment\n"),
    },
    {
      name: "body-only edit",
      edit: (t) =>
        t.write(
          "src/a.rs",
          rustA.replace("    1\n", "    let _ = 0;\n    1\n"),
        ),
    },
    {
      name: "new export in a glob-imported module",
      edit: (t) =>
        t.write("src/a.rs", rustA + "\npub fn other() -> u32 {\n    3\n}\n"),
    },
    {
      name: "add a module that declares a name another file uses",
      edit: (t) => {
        t.write("src/a.rs", rustA + "\npub use crate::extra::extra;\n");
        t.write("src/extra.rs", "pub fn extra() -> u32 {\n    4\n}\n");
        t.write("src/lib.rs", "pub mod a;\npub mod b;\npub mod extra;\n");
      },
      check: (store) =>
        assert.equal(targetFile(store, "src/b.rs", "extra"), "src/extra.rs"),
    },
    {
      name: "a local declaration shadows the glob import",
      edit: (t) =>
        t.write("src/b.rs", rustB + "\nfn hello() -> u32 {\n    5\n}\n"),
      check: (store) =>
        assert.equal(targetFile(store, "src/b.rs", "hello"), "src/b.rs"),
    },
    {
      name: "delete the added module file",
      edit: (t) => t.remove("src/extra.rs"),
    },
    {
      name: "rename a module file",
      edit: (t) => {
        t.rename("src/b.rs", "src/user.rs");
        t.write("src/lib.rs", "pub mod a;\npub mod user;\npub mod extra;\n");
      },
    },
    {
      name: "remove a declaration other files use",
      edit: (t) =>
        t.write("src/a.rs", rustA.replace(/impl T \{[\s\S]*\}\n$/, "")),
    },
    {
      name: "a syntax error fails the edited file",
      edit: (t) => t.write("src/a.rs", rustA + "\npub fn broken( {\n"),
    },
    {
      name: "repair it",
      edit: (t) => t.write("src/a.rs", rustA),
    },
    {
      name: "change Cargo.toml (crate name)",
      edit: (t) =>
        t.write(
          "Cargo.toml",
          '[package]\nname = "renamed"\nversion = "0.1.0"\nedition = "2021"\n',
        ),
    },
    {
      name: "re-export a function under an alias another file calls",
      edit: (t) => {
        t.write("src/alias.rs", "pub use crate::a::hello as greeting;\n");
        t.write(
          "src/caller.rs",
          "pub fn call() -> u32 {\n    crate::alias::greeting()\n}\n",
        );
        t.write(
          "src/lib.rs",
          "pub mod a;\npub mod user;\npub mod extra;\npub mod alias;\npub mod caller;\n",
        );
      },
    },
    {
      name: "rename the function the alias re-exports",
      edit: (t) =>
        t.write("src/a.rs", rustA.replace("pub fn hello()", "pub fn hallo()")),
      check: (store) =>
        assert.equal(
          targetFile(store, "src/caller.rs", "crate::alias::greeting"),
          null,
        ),
    },
    {
      name: "rename it back",
      edit: (t) => t.write("src/a.rs", rustA),
      check: (store) =>
        assert.equal(
          targetFile(store, "src/caller.rs", "crate::alias::greeting"),
          "src/a.rs",
        ),
    },
  ];
  const compared = await equalAfterEveryStep(
    {
      "Cargo.toml":
        '[package]\nname = "fixture"\nversion = "0.1.0"\nedition = "2021"\n',
      "src/lib.rs": "pub mod a;\npub mod b;\n",
      "src/a.rs": rustA,
      "src/b.rs": rustB,
    },
    steps,
  );
  assert.equal(compared.length, steps.length + 1);
});

const tsA = `export function hello(): string {
  return "hello";
}

export * from "./c";
`;
const tsB = `import { hello, shared, extra } from "./a";
import { helper } from "@fixture/lib";

export function useIt(): string {
  return hello() + shared() + extra() + helper();
}
`;
const tsconfig = JSON.stringify({
  compilerOptions: {
    strict: true,
    module: "nodenext",
    moduleResolution: "nodenext",
  },
  include: ["src", "packages"],
});

test("TypeScript: incremental re-index equals a cold index after every kind of edit", async () => {
  const steps = [
    {
      name: "comment-only edit",
      edit: (t) => t.write("src/a.ts", tsA + "\n// trailing comment\n"),
    },
    {
      name: "body-only edit",
      edit: (t) =>
        t.write(
          "src/a.ts",
          tsA.replace('return "hello";', 'void 0;\n  return "hello!";'),
        ),
    },
    {
      name: "a new export shadows a re-exported name",
      edit: (t) =>
        t.write(
          "src/a.ts",
          tsA + "\nexport function shared(): string {\n  return 'a';\n}\n",
        ),
      check: (store) =>
        assert.equal(targetFile(store, "src/b.ts", "shared"), "src/a.ts"),
    },
    {
      name: "add a file that declares a name another file uses",
      edit: (t) => {
        t.write(
          "src/extra.ts",
          "export function extra(): string {\n  return 'x';\n}\n",
        );
        t.write("src/a.ts", tsA + 'export * from "./extra";\n');
      },
      check: (store) =>
        assert.equal(targetFile(store, "src/b.ts", "extra"), "src/extra.ts"),
    },
    {
      name: "delete that file",
      edit: (t) => t.remove("src/extra.ts"),
    },
    {
      name: "rename a file",
      edit: (t) => t.rename("src/b.ts", "src/user.ts"),
    },
    {
      name: "remove a declaration other files use",
      edit: (t) => t.write("src/c.ts", "export const unrelated = 1;\n"),
    },
    {
      name: "a syntax error fails the edited file",
      edit: (t) => t.write("src/a.ts", tsA + "\nexport function broken( {\n"),
    },
    {
      name: "change a workspace package.json (package name)",
      edit: (t) =>
        t.write(
          "packages/lib/package.json",
          JSON.stringify({
            name: "@fixture/other",
            version: "1.0.0",
            main: "index.ts",
          }),
        ),
    },
    {
      name: "change tsconfig.json (drop the source folder)",
      edit: (t) =>
        t.write(
          "tsconfig.json",
          JSON.stringify({
            compilerOptions: { strict: true },
            include: ["packages"],
          }),
        ),
    },
  ];
  const compared = await equalAfterEveryStep(
    {
      "package.json": JSON.stringify({
        name: "fixture",
        private: true,
        workspaces: ["packages/*"],
      }),
      "tsconfig.json": tsconfig,
      "packages/lib/package.json": JSON.stringify({
        name: "@fixture/lib",
        version: "1.0.0",
        main: "index.ts",
      }),
      "packages/lib/index.ts":
        "export function helper(): string {\n  return 'h';\n}\n",
      "src/a.ts": tsA,
      "src/b.ts": tsB,
      "src/c.ts": "export function shared(): string {\n  return 'c';\n}\n",
    },
    steps,
  );
  assert.equal(compared.length, steps.length + 1);
});

test("TypeScript with installed declarations: a re-index equals a cold index, also after metadata-only changes", async () => {
  const declaration = "node_modules/kit/index.d.ts";
  const kit =
    "export declare class Page {\n  locate(): string;\n}\nexport declare function open(): Page;\n";
  const named = (store) =>
    graphStore
      .links(store)
      .some(
        (link) =>
          link.file === "src/main.ts" &&
          link.resolution === "library" &&
          link.libraries?.some((item) => item.unit === "kit"),
      );
  const settings = (types, include = ["src"]) =>
    JSON.stringify({
      compilerOptions: {
        strict: true,
        module: "nodenext",
        moduleResolution: "nodenext",
        ...(types && { types }),
      },
      include,
    });
  /** The edit was analysed alone, as the cold index beside it never is. */
  const scoped = (check) => (store) => {
    assert.ok(graphWork.counts["analyze.typescript.scopedExtracted"]);
    check(store);
  };
  const used = (body) => `export function used(): void {\n  ${body}\n}\n`;
  const outside = (resolution) => (store) => {
    const link = graphStore
      .links(store)
      .find(({ file, kind }) => file === "test/use.ts" && kind === "calls");
    assert.equal(link.resolution, resolution, JSON.stringify(link.data));
  };
  const steps = [
    {
      name: "an installed declaration's mode changes, not its bytes",
      edit: (t) => t.chmod(declaration, 0o600),
      check: (store) => assert.ok(named(store), "kit stays a named library"),
    },
    {
      name: "a second hard link to an installed declaration (a shared store)",
      edit: (t) => t.link(declaration, "node_modules/kit/store-link.d.ts"),
      check: (store) => assert.ok(named(store), "kit stays a named library"),
    },
    {
      name: "an installed declaration gains a member",
      edit: (t) =>
        t.write(
          declaration,
          kit.replace(
            "locate(): string;",
            "locate(): string;\n  close(): void;",
          ),
        ),
    },
    {
      name: "a source file uses the new member",
      edit: (t) =>
        t.write(
          "src/main.ts",
          'import { open } from "kit";\n\nopen().locate();\nopen().close();\n',
        ),
    },
    // The type packages of a file outside every config (nearest-types.ts).
    {
      name: "the config names a type package that is not there",
      edit: (t) => t.write("tsconfig.json", settings(["checks"])),
      check: outside("unresolved"),
    },
    {
      name: "that package is installed",
      edit: (t) => {
        t.write(
          "node_modules/checks/package.json",
          '{"name":"checks","version":"1.0.0","types":"index.d.ts"}',
        );
        t.write(
          "node_modules/checks/index.d.ts",
          "declare function check(): void;\n",
        );
      },
      check: outside("library"),
    },
    {
      name: "the config includes the file",
      edit: (t) =>
        t.write("tsconfig.json", settings(["checks"], ["src", "test"])),
      check: outside("library"),
    },
    {
      name: "the config leaves the file out and names no packages",
      edit: (t) => t.write("tsconfig.json", settings()),
      check: outside("unresolved"),
    },
    {
      name: "the config names the package again",
      edit: (t) => t.write("tsconfig.json", settings(["checks"])),
      check: outside("library"),
    },
    {
      name: "the file's call moves into a function another such file calls",
      edit: (t) => {
        t.write("test/use.ts", used("check();"));
        t.write("test/reads.ts", 'import { used } from "./use";\nused();\n');
      },
      check: outside("library"),
    },
    {
      name: "an edit inside that function",
      edit: (t) => t.write("test/use.ts", used("void 0;\n  check();")),
      check: scoped(outside("library")),
    },
    {
      name: "the config names no packages after it",
      edit: (t) => t.write("tsconfig.json", settings()),
      check: outside("unresolved"),
    },
    {
      name: "an edit inside the function without them",
      edit: (t) => t.write("test/use.ts", used("check();\n  void 0;")),
      check: scoped(outside("unresolved")),
    },
    {
      name: "the config names them after it",
      edit: (t) => t.write("tsconfig.json", settings(["checks"])),
      check: outside("library"),
    },
    {
      name: "a second config beside it disagrees",
      edit: (t) => t.write("tsconfig.build.json", settings([])),
      check: outside("unresolved"),
    },
    {
      name: "the second config goes",
      edit: (t) => t.remove("tsconfig.build.json"),
      check: outside("library"),
    },
    {
      name: "the package goes",
      edit: (t) => t.remove("node_modules/checks/index.d.ts"),
      check: outside("unresolved"),
    },
  ];
  const compared = await equalAfterEveryStep(
    {
      "package.json": JSON.stringify({
        name: "fixture",
        private: true,
        dependencies: { kit: "1.0.0" },
      }),
      "tsconfig.json": settings(),
      "test/use.ts": "check();\n",
      "node_modules/kit/package.json": JSON.stringify({
        name: "kit",
        version: "1.0.0",
        types: "index.d.ts",
      }),
      [declaration]: kit,
      "src/main.ts": 'import { open } from "kit";\n\nopen().locate();\n',
    },
    steps,
  );
  assert.equal(compared.length, steps.length + 1);
});
function commandTree(files) {
  const base = mkdtempSync(join(tmpdir(), "c33-command-"));
  const root = join(base, "tree");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return {
    base,
    root,
    graph: join(root, ".pymtheg/rebuildable/code-graph.sqlite"),
  };
}
const installedFiles = {
  "package.json": JSON.stringify({
    name: "fixture",
    private: true,
    dependencies: { kit: "1.0.0" },
  }),
  "tsconfig.json": JSON.stringify({
    compilerOptions: {
      strict: true,
      module: "nodenext",
      moduleResolution: "nodenext",
    },
    include: ["src"],
  }),
  "node_modules/kit/package.json": JSON.stringify({
    name: "kit",
    version: "1.0.0",
    types: "index.d.ts",
  }),
  "node_modules/kit/index.d.ts":
    "export declare class Page {\n  locate(): string;\n}\nexport declare function open(): Page;\n",
  "src/main.ts": 'import { open } from "kit";\n\nopen().locate();\n',
  // The package manager's shared store, present before the first index.
  "node_modules/.pnpm/lock.yaml": "lockfileVersion: '9.0'\n",
};
let coldStep = 0;
async function differencesFromCold({ base, root, graph }) {
  const warm = storeRows(graph);
  const path = join(base, `cold-${coldStep++}.sqlite`);
  const cold = openSqliteGraphStore(path, warm.project[0]);
  try {
    await indexProject(root, registry, graphStore.graphStorage(cold));
  } finally {
    graphStore.close(cold);
  }
  return compareRows(warm, storeRows(path));
}

test("a no-edit index writes nothing and answers beside another writer", async () => {
  const tree = commandTree(installedFiles);
  try {
    // The graph an earlier release left goes with the first completed index.
    const earlier = storagePath(tree.root, "graphBefore", true);
    writeFileSync(earlier, "left by an earlier release");
    const first = await executeGraph({ command: "index", root: tree.root });
    assert.equal(first.sync.complete, true);
    assert.equal(existsSync(earlier), false);
    const before = readFileSync(tree.graph);
    const unchanged = await executeGraph({ command: "index", root: tree.root });
    assert.equal(unchanged.sync.complete, true);
    assert.deepEqual(readFileSync(tree.graph), before);
    // Another connection holds the write lock with an uncommitted graph
    // write and does not wait: the answer is the committed graph.
    const writer = openSqliteGraphStore(tree.graph);
    try {
      writer.db.exec("BEGIN IMMEDIATE");
      writer.db.exec("DELETE FROM link");
      assert.equal(graphStore.counts(writer).links, 0);
      const beside = await executeGraph({ command: "index", root: tree.root });
      assert.equal(beside.sync.complete, true);
      assert.equal(beside.sync.revision, first.sync.revision);
      assert.deepEqual(beside.counts, first.counts);
    } finally {
      writer.db.exec("ROLLBACK");
      graphStore.close(writer);
    }
    assert.deepEqual(readFileSync(tree.graph), before);
    // Metadata a copy or restore of the tree moves (ctime here; inodes too),
    // with the same bytes, modes and mtimes: a sync finds nothing changed,
    // and an index records the new stamps and keeps the analysis.
    const installed = join(tree.root, "node_modules");
    for (const path of [
      installed,
      ...readdirSync(installed, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => join(entry.parentPath, entry.name)),
    ])
      chmodSync(path, statSync(path).mode);
    const restored = await executeGraph({ command: "sync", root: tree.root });
    assert.equal(restored.sync.complete, true);
    assert.equal(restored.sync.report, null);
    // One that such a release, still in use, has made since is its own.
    writeFileSync(earlier, "made again");
    const restamped = await executeGraph({ command: "index", root: tree.root });
    assert.equal(readFileSync(earlier, "utf8"), "made again");
    assert.deepEqual(restamped.sync.report?.analysisPaths, [
      { module: "typescript", path: "reused" },
    ]);
    assert.deepEqual(await differencesFromCold(tree), []);
  } finally {
    rmSync(tree.base, { recursive: true, force: true });
  }
});
