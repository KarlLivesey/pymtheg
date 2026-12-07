// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeGraph } from "../dist/graph/commands.js";
import { discoverLanguages, languageRegistry } from "../dist/graph/index.js";
import { injectedExtractionFaults } from "../dist/graph/languages/typescript/index.js";
async function project(files, run) {
  const root = await mkdtemp(join(tmpdir(), "pym-stable-failures-"));
  try {
    for (const [path, text] of Object.entries(files))
      await writeFile(join(root, path), text);
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
const answerOnly = ({ ...rest }) => {
  delete rest.sync;
  return rest;
};
const broken = {
  "bad.go": "package p\nfunc bad( {",
  "bad.rs": "fn bad( {",
  "bad.js": "function bad( {",
  "bad.ts": "function bad( {",
};

test("warm Go/Rust/JS/TS content failures skip indexing, remain named, and each edit invalidates only that source", async () => {
  await project(
    { ...broken, "good.ts": "export function good() { return 1; }" },
    async (root) => {
      const run = () =>
        executeGraph({ root, command: "search", args: ["good"] });
      let first = await run();
      const paths = Object.keys(broken).sort();
      assert.deepEqual(
        first.failedFiles.map((f) => f.path),
        paths,
      );
      assert.equal(first.sync.complete, true);
      {
        const phases = [];
        const warm = await executeGraph(
          { root, command: "search", args: ["good"] },
          { progress: (p) => phases.push(p) },
        );
        assert.equal(warm.sync.mode, "unchanged");
        assert.equal(warm.sync.report, null);
        assert.deepEqual(phases, []);
        assert.equal(
          JSON.stringify(answerOnly(warm)),
          JSON.stringify(answerOnly(first)),
        );
        assert.deepEqual(
          warm.warnings.find((w) => w.code === "failed-files").files,
          paths,
        );
      }
      const fixes = {
        "bad.js": "function fixedJS() {}",
        "bad.ts": "function fixedTS() {}",
        "bad.go": "package p\nfunc FixedGo() {}",
        "bad.rs": "fn fixed_rust() {}",
      };
      for (const [path, text] of Object.entries(fixes)) {
        await writeFile(join(root, path), text);
        const fixed = await run();
        assert.equal(fixed.sync.mode, "updated");
        assert.equal(fixed.sync.complete, true);
        assert.equal(fixed.sync.report.indexed, 1);
        assert.equal(fixed.sync.report.unchanged, 4);
        paths.splice(paths.indexOf(path), 1);
        assert.deepEqual(
          fixed.failedFiles.map((f) => f.path),
          paths,
        );
        const warm = await run();
        assert.equal(warm.sync.mode, "unchanged");
        assert.equal(
          JSON.stringify(answerOnly(warm)),
          JSON.stringify(answerOnly(fixed)),
        );
      }
    },
  );
});

test("module-version changes retry stored JS/TS content failures; context changes rebuild analysis", async () => {
  await project(
    {
      "bad.js": broken["bad.js"],
      "bad.ts": broken["bad.ts"],
      "good.ts": "export const good = 1;",
    },
    async (root) => {
      const registry = await discoverLanguages();
      const run = (reg) =>
        executeGraph(
          { root, command: "search", args: ["good"] },
          { registry: reg },
        );
      assert.equal((await run(registry)).sync.complete, true);
      assert.equal((await run(registry)).sync.mode, "unchanged");
      let changed;
      const bumped = languageRegistry(
        registry.modules.map((m) =>
          m.id === "typescript"
            ? {
                ...m,
                version: m.version + "-test",
                analyze(c) {
                  changed = c.changedFiles;
                  return m.analyze(c);
                },
              }
            : m,
        ),
      );
      const retry = await run(bumped);
      assert.deepEqual(changed, ["bad.js", "bad.ts", "good.ts"]);
      assert.equal(retry.sync.report.indexed, 3);
      assert.equal(retry.sync.complete, true);
      assert.equal((await run(bumped)).sync.mode, "unchanged");
      await writeFile(
        join(root, "tsconfig.json"),
        JSON.stringify({ compilerOptions: { strict: true } }),
      );
      const context = await run(bumped);
      assert.equal(context.sync.mode, "updated");
      assert.equal(context.sync.complete, true);
      assert.equal((await run(bumped)).sync.mode, "unchanged");
    },
  );
});

test("real TypeScript operational failures are retried by an explicit index and named meanwhile", async () => {
  await project(
    {
      "fault.ts": "export function good() { return 1; }",
      "kept.ts": "export const kept = 1;\n",
      "go.mod": "module example.com/other\n",
      "other.go": "package other\n\nfunc Other() int { return 1 }\n",
    },
    async (root) => {
      injectedExtractionFaults.add("fault.ts");
      const run = () =>
        executeGraph({ root, command: "search", args: ["good"] });
      const failed = (result) => result.failedFiles.map((f) => f.path);
      try {
        const first = await run();
        assert.equal(first.sync.mode, "updated");
        assert.equal(first.sync.report.indexed, 3);
        assert.deepEqual(failed(first), ["fault.ts"]);
        assert.match(first.failedFiles[0].reason, /Internal error/);
        // A sync answers from the index, naming the file; it does not retry.
        const again = await run();
        assert.equal(again.sync.mode, "unchanged");
        assert.deepEqual(failed(again), ["fault.ts"]);
        assert.equal(again.status, "incomplete");
        const retried = await executeGraph({ root, command: "index" });
        assert.equal(retried.sync.report.indexed, 1);
        assert.deepEqual(failed(retried), ["fault.ts"]);
      } finally {
        injectedExtractionFaults.delete("fault.ts");
      }
      // Another language's edit: the sync keeps the failure of the
      // unchanged file and TypeScript reuses its analysis; the fault is
      // gone, but only an explicit index retries the file.
      await writeFile(
        join(root, "other.go"),
        "package other\n\nfunc Other() int { return 2 }\n",
      );
      const edited = await run();
      assert.equal(edited.sync.mode, "updated");
      assert.deepEqual(failed(edited), ["fault.ts"]);
      const recovered = await executeGraph({ root, command: "index" });
      assert.equal(recovered.sync.complete, true);
      assert.deepEqual(recovered.failedFiles, []);
      assert.equal((await run()).sync.mode, "unchanged");
    },
  );
});

test("unclassified/context-dependent analysis failures are retried by an explicit index; thrown analysis and bad output by every sync", async () => {
  for (const kind of ["unclassified", "transient", "throw", "invalid"])
    await project({ "a.x": "x", "b.y": "y" }, async (root) => {
      let calls = 0;
      let changed;
      const registry = languageRegistry([
        {
          id: "x",
          version: "1",
          extensions: [".x"],
          analyze(context) {
            calls++;
            changed = context.changedFiles;
            if (kind === "throw") throw Error("analysis crashed");
            return [
              {
                path: "a.x",
                result: {
                  status: "failed",
                  diagnostics: [{ message: "context-dependent failure" }],
                  symbols: [],
                  links: [],
                  ...(kind === "transient"
                    ? { failureKind: "transient" }
                    : kind === "invalid"
                      ? { failureKind: "Content" }
                      : {}),
                },
              },
            ];
          },
        },
        {
          id: "y",
          version: "1",
          extensions: [".y"],
          analyze: () => [
            {
              path: "b.y",
              result: {
                status: "clean",
                diagnostics: [],
                symbols: [],
                links: [],
              },
            },
          ],
        },
      ]);
      // A module error leaves no completion, so every sync runs again.
      const everySync = kind === "throw" || kind === "invalid";
      for (let i = 1; i <= 2; i++) {
        const result = await executeGraph(
          { root, command: "search", args: ["x"] },
          { registry },
        );
        assert.equal(calls, everySync ? i : 1, kind);
        assert.equal(
          result.sync.mode,
          everySync || i === 1 ? "updated" : "unchanged",
          kind,
        );
        assert.equal(result.sync.complete, !everySync, kind);
      }
      if (!everySync) {
        // Another module's edit: a sync keeps the failure of the unchanged
        // file, so its module is told nothing of its own changed; an
        // explicit index retries the file.
        await writeFile(join(root, "b.y"), "y2");
        const edited = await executeGraph(
          { root, command: "search", args: ["x"] },
          { registry },
        );
        assert.equal(edited.sync.mode, "updated", kind);
        assert.deepEqual(changed, [], kind);
        await executeGraph({ root, command: "index" }, { registry });
        assert.deepEqual(changed, ["a.x"], kind);
      }
    });
});

test("configuration failures and Program-only JS syntax diagnostics are not certified as per-file content failures", async () => {
  for (const files of [
    { "a.ts": "export const good = 1;", "tsconfig.json": "{ invalid" },
    { "a.js": "const good: number = 1;" },
  ])
    await project(files, async (root) => {
      for (const mode of ["updated", "unchanged"]) {
        const result = await executeGraph({
          root,
          command: "search",
          args: ["good"],
        });
        assert.equal(result.sync.mode, mode);
        assert.equal(result.failedFiles.length, 1);
      }
      // Not certified: an explicit index tries the file again.
      const retried = await executeGraph({ root, command: "index" });
      assert.ok(retried.sync.report.indexed > 0);
      assert.equal(retried.failedFiles.length, 1);
    });
});

// C-85: a source whose bytes are not valid UTF-8 is a named failure with
// its cause, through changed bytes, until a repair is indexed; a new break
// is named again.
test("undecodable source bytes are a named failure until repaired", async () => {
  const ENCODING =
    "Unsupported source encoding: expected valid UTF-8 or UTF-16 with a byte-order mark";
  await project(
    {
      "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true } }),
      "a.ts": "export function helper(): number {\n  return 1;\n}\n",
      "bad.ts": Buffer.from([0xff]),
    },
    async (root) => {
      const run = () =>
        executeGraph({ root, command: "search", args: ["repaired"] });
      const failure = (result) =>
        result.failedFiles.map((f) => [f.path, f.reason]);
      assert.deepEqual(failure(await run()), [["bad.ts", ENCODING]]);
      assert.deepEqual(failure(await run()), [["bad.ts", ENCODING]]);
      // A UTF-16LE byte-order mark followed by half a code unit.
      await writeFile(join(root, "bad.ts"), Buffer.from([0xff, 0xfe, 0x00]));
      assert.deepEqual(failure(await run()), [["bad.ts", ENCODING]]);
      await writeFile(join(root, "bad.ts"), "export const repaired = 1;\n");
      const repaired = await run();
      assert.equal(repaired.sync.complete, true);
      assert.deepEqual(repaired.failedFiles, []);
      assert.ok(repaired.data.matches.length > 0, JSON.stringify(repaired));
      await writeFile(join(root, "bad.ts"), Buffer.from([0xff]));
      assert.deepEqual(failure(await run()), [["bad.ts", ENCODING]]);
    },
  );
});
