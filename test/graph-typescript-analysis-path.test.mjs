// SPDX-License-Identifier: MIT
// The index command's report says which TypeScript analysis path ran.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openSqliteGraphStore } from "../dist/graph/store.js";
import { languageRegistry } from "../dist/graph/index.js";
import { executeGraph } from "../dist/graph/commands.js";
import { formatGraph } from "../dist/cli/graph.js";
import typescript, {
  injectedExtractionFaults,
  typescriptModule,
} from "../dist/graph/languages/typescript/index.js";
import * as graphStore from "../dist/graph/store.js";

test("the index report names the TypeScript analysis path", async () => {
  const root = await mkdtemp(join(tmpdir(), "c38a-path-"));
  const write = async (path, text) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  };
  const f = "export function f(): string {\n  return 'f';\n}\n";
  try {
    await write(
      "tsconfig.json",
      JSON.stringify({
        compilerOptions: {
          strict: true,
          module: "ESNext",
          moduleResolution: "Bundler",
        },
        include: ["src"],
      }),
    );
    await write("src/f.ts", f);
    await write("src/g.ts", 'import { f } from "./f";\nf().toUpperCase();\n');
    const registry = languageRegistry([typescript]);
    let text = "";
    const index = async () => {
      const response = await executeGraph(
        { command: "index", root },
        { registry },
      );
      assert.equal(response.status, "ok");
      text = formatGraph(response);
      return response.sync.report?.analysisPaths;
    };
    assert.deepEqual(await index(), [
      { module: "typescript", path: "full", note: "no previous index" },
    ]);
    assert.match(text, /^Analysis typescript: full \(no previous index\)$/m);
    // Nothing changed: the stored results are reused, no program built.
    // With the production modules a no-edit index takes the verified
    // shortcut (C-33) instead, which reports `reused` too (tested below).
    assert.deepEqual(await index(), [{ module: "typescript", path: "reused" }]);
    assert.match(text, /^Analysis typescript: reused$/m);
    // A body edit preserves the surface, so only the edited file is extracted.
    await write(
      "src/f.ts",
      f.replace("  return 'f';", "  void 0;\n  return 'f';"),
    );
    assert.deepEqual(await index(), [{ module: "typescript", path: "scoped" }]);
    assert.match(text, /^Analysis typescript: scoped$/m);
    // An added export: extracted with the files that can see it (g.ts).
    await write("src/f.ts", f + "export const g = 1;\n");
    assert.deepEqual(await index(), [{ module: "typescript", path: "scoped" }]);
    // A receiver walk records the other files it reads: k.ts follows `o`
    // to h.ts's literal.
    await write("src/h.ts", "export const pick = { run() { return 1; } };\n");
    await write(
      "src/k.ts",
      'import { pick } from "./h";\nconst o = Math.random() ? pick : { run() { return 2; } };\no.run();\n',
    );
    await index();
    const store = openSqliteGraphStore(
      join(root, ".pymtheg/rebuildable/code-graph.sqlite"),
    );
    try {
      const { data } = graphStore.getFile(store, "src/k.ts").result;
      assert.deepEqual(
        [data.followedInto, data.followedBodies],
        [["src/h.ts"], [[0]]],
      );
    } finally {
      graphStore.close(store);
    }
    // A body edit no other walk read is scoped beside k.ts's walk. After one
    // in the file k.ts's walk read, k.ts is analysed again with it, though it
    // looks up who makes an object. Two edited files are not scoped.
    await write(
      "src/f.ts",
      f.replace("  return 'f';", "  void 1;\n  return 'f';") +
        "export const g = 1;\n",
    );
    assert.deepEqual(await index(), [{ module: "typescript", path: "scoped" }]);
    await write(
      "src/h.ts",
      "export const pick = { run() { void 0; return 1; } };\n",
    );
    assert.deepEqual(await index(), [{ module: "typescript", path: "scoped" }]);
    await write("src/h.ts", "export const pick = { run() { return 1; } };\n");
    await write("src/f.ts", f);
    assert.deepEqual(await index(), [
      { module: "typescript", path: "full", declined: ["not one edited file"] },
    ]);
    assert.match(
      text,
      /^Analysis typescript: full \(scoped declined: not one edited file\)$/m,
    );
    // A failure a sync keeps (#926) stands as stored outside the programs
    // that load the edited file: a body edit is still scoped. In one of
    // them, it is not.
    const sync = async () =>
      (
        await executeGraph(
          { command: "search", root, args: ["f"] },
          { registry },
        )
      ).sync.report?.analysisPaths;
    await write(
      "other/tsconfig.json",
      JSON.stringify({ compilerOptions: { strict: true }, include: ["."] }),
    );
    await write("other/crash.ts", "export const crash = 1;\n");
    await write("src/crash.ts", "export const near = 1;\n");
    injectedExtractionFaults.add("other/crash.ts");
    try {
      await executeGraph({ command: "index", root }, { registry });
      await write(
        "src/f.ts",
        f.replace("  return 'f';", "  void 2;\n  return 'f';") +
          "export const g = 1;\n",
      );
      assert.deepEqual(await sync(), [
        { module: "typescript", path: "scoped" },
      ]);
      injectedExtractionFaults.add("src/crash.ts");
      await executeGraph({ command: "index", root }, { registry });
      await write(
        "src/f.ts",
        f.replace("  return 'f';", "  void 3;\n  return 'f';") +
          "export const g = 1;\n",
      );
      assert.deepEqual(await sync(), [
        {
          module: "typescript",
          path: "full",
          declined: ["a loading program loads a result it cannot stand on"],
        },
      ]);
    } finally {
      injectedExtractionFaults.clear();
    }
    // A program that refused a file at its source budget is not among the
    // file's loaders, yet an edit can let it load the file: such a result
    // still blocks a scoped analysis, and the edit matches a cold index.
    const budgeted = await mkdtemp(join(tmpdir(), "c38a-budget-"));
    const put = async (path, text) => {
      await mkdir(dirname(join(budgeted, path)), { recursive: true });
      await writeFile(join(budgeted, path), text);
    };
    const small = languageRegistry([
      typescriptModule({ programCharacters: 240 }),
    ]);
    const edit = "export function f() {}\n";
    await put("lib/tsconfig.json", "{}\n");
    await put("lib/edit.ts", edit + "// " + "c".repeat(118) + "\n");
    // The app's roots fit; what they import, in order, does not.
    await put(
      "app/tsconfig.json",
      JSON.stringify({ files: ["use.ts", "z-late.ts"] }),
    );
    await put(
      "app/pad.ts",
      "export const pad = 1;\n// " + "p".repeat(94) + "\n",
    );
    await put(
      "app/use.ts",
      'import "./pad";\nimport { f } from "../lib/edit";\nf(); // call-f\n',
    );
    await put(
      "app/z-late.ts",
      "export const late = 1;\n// " + "z".repeat(43) + "\n",
    );
    await executeGraph(
      { command: "index", root: budgeted },
      { registry: small },
    );
    await put("lib/edit.ts", edit);
    const synced = await executeGraph(
      { command: "search", root: budgeted, args: ["f"] },
      { registry: small },
    );
    // The call to f in app/use.ts: resolved into lib/edit.ts, as cold.
    const graph = openSqliteGraphStore(
      join(budgeted, ".pymtheg/rebuildable/code-graph.sqlite"),
      undefined,
      { readOnly: true },
    );
    const call = graphStore
      .linksForFile(graph, "app/use.ts")
      .filter(({ kind }) => kind === "calls")
      .map(({ resolution, targetId }) => ({
        resolution,
        file: graphStore.getSymbol(graph, targetId)?.file,
      }));
    graphStore.close(graph);
    assert.deepEqual(
      [synced.sync.report?.analysisPaths?.[0]?.path, call],
      ["full", [{ resolution: "resolved", file: "lib/edit.ts" }]],
    );
    await rm(budgeted, { recursive: true, force: true });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const cli = fileURLToPath(new URL("../dist/cli/main.js", import.meta.url));
/** The real CLI's `graph index`: its JSON response and, from a second
 * copy of the same steps, its printed text (see `steps`). */
function cliIndex(root, json) {
  const result = spawnSync(
    process.execPath,
    [cli, "graph", "index", ...(json ? ["--json"] : []), "--root", root],
    { encoding: "utf8" },
  );
  assert.ifError(result.error);
  assert.equal(result.signal, null, result.stderr);
  return result.stdout;
}
/**
 * Runs `steps` (each writes files, then indexes) twice, in two copies of a
 * project: once reading the JSON report's `analysisPaths`, once the
 * printed `Analysis` lines.
 */
async function bothWays(files, steps) {
  const out = { json: [], text: [] };
  for (const mode of ["json", "text"]) {
    const root = await mkdtemp(join(tmpdir(), "c38a-cli-"));
    try {
      const write = async (path, text) => {
        await mkdir(dirname(join(root, path)), { recursive: true });
        await writeFile(join(root, path), text);
      };
      for (const [path, text] of Object.entries(files)) await write(path, text);
      for (const step of steps) {
        await step(write, root);
        const stdout = cliIndex(root, mode === "json");
        out[mode].push(
          mode === "json"
            ? (JSON.parse(stdout).sync.report?.analysisPaths ?? null)
            : stdout.split("\n").filter((line) => line.startsWith("Analysis ")),
        );
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
  return out;
}

test("the real CLI reports each TypeScript path, and none for Go, in JSON and text", async () => {
  const a = "export function a(): number {\n  return 1;\n}\n";
  const got = await bothWays(
    {
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          strict: true,
          module: "ESNext",
          moduleResolution: "Bundler",
        },
        include: ["."],
      }),
      "a.ts": a,
      "go.mod": "module example.com/app\n\ngo 1.22\n",
      "main.go":
        "package main\n\nfunc helper() {}\n\nfunc main() { helper() }\n",
    },
    [
      async () => {},
      async (write) =>
        write("a.ts", a.replace("  return", "  void 0;\n  return")),
      // No edit: the verified shortcut.
      async () => {},
      // An edit, then a run that claims the store before analysis and is
      // stopped there: its mark stays, as after a signal or a crash.
      async (write, root) => {
        await write("a.ts", a.replace("  return", "  void 1;\n  return"));
        const store = openSqliteGraphStore(
          join(root, ".pymtheg/rebuildable/code-graph.sqlite"),
        );
        try {
          graphStore.beginIndexRun(store);
          graphStore.claimIndexRun(store);
        } finally {
          graphStore.close(store);
        }
      },
    ],
  );
  assert.deepEqual(got, {
    json: [
      [{ module: "typescript", path: "full", note: "no previous index" }],
      [{ module: "typescript", path: "scoped" }],
      [{ module: "typescript", path: "reused" }],
      [{ module: "typescript", path: "full", declined: ["no previous facts"] }],
    ],
    text: [
      ["Analysis typescript: full (no previous index)"],
      ["Analysis typescript: scoped"],
      ["Analysis typescript: reused"],
      ["Analysis typescript: full (scoped declined: no previous facts)"],
    ],
  });
});
