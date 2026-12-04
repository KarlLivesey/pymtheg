// SPDX-License-Identifier: MIT
// C-85: a claimed source whose complete bytes are not valid UTF-8 is read and
// hashed on every index. When its bytes are the same as the stored record's
// and that record is exactly the decoding failure, by this module version, it
// is unchanged, so an otherwise unchanged TypeScript project reuses its
// analysis instead of taking the full path. Its failure stays reported. A
// read error, changed bytes, a repair, a module change and an unfinished run
// are not reused, and every warm store equals a cold index of the same tree.
import assert from "node:assert/strict";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  discoverLanguages,
  indexProject,
  LanguageRegistry,
  SqliteGraphStore,
} from "../dist/graph/index.js";
import { graphWork, resetGraphWork } from "../dist/graph/work.js";
import { compareRows, storeRows } from "../scripts/reindex/dump.mjs";

const production = await discoverLanguages();
// The TypeScript module also accepts BOM-marked UTF-16, so its decoding
// failure names both encodings.
const ENCODING =
  "Unsupported source encoding: expected valid UTF-8 or UTF-16 with a byte-order mark";
const files = {
  "package.json": JSON.stringify({ name: "fixture", private: true }),
  "tsconfig.json": JSON.stringify({
    compilerOptions: { strict: true },
    include: ["src"],
  }),
  "src/a.ts": "export function helper(): number {\n  return 1;\n}\n",
  "src/b.ts": 'import { helper } from "./a";\nexport const value = helper();\n',
  "src/bad.ts": Buffer.from([0xff]),
};

function tree(extra = {}) {
  const base = mkdtempSync(join(tmpdir(), "c85-encoding-"));
  const root = join(base, "tree");
  for (const [path, content] of Object.entries({ ...files, ...extra })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return { base, root };
}

async function index(root, path, registry = production) {
  const store = new SqliteGraphStore(path, "fixture");
  try {
    resetGraphWork();
    const report = await indexProject(root, registry, store);
    return { report, reads: graphWork.counts["index.filesRead"] ?? 0 };
  } finally {
    store.close();
  }
}

/** The rows of a cold index of `root` as it is now. */
async function cold(base, root, registry = production) {
  const path = join(base, `cold-${Math.random().toString(36).slice(2)}.sqlite`);
  await index(root, path, registry);
  return storeRows(path);
}

const typescriptPath = (report) =>
  report.analysisPaths
    ?.filter(({ module }) => module === "typescript")
    .map(({ path, declined }) =>
      declined ? `${path}: ${declined.join(", ")}` : path,
    );
const encodingErrors = (report) =>
  report.errors
    .filter(({ message }) => message === ENCODING)
    .map(({ path }) => path);

test("C-85: the same undecodable bytes are unchanged, reread and still reported, and TypeScript reuses its analysis", async () => {
  const { base, root } = tree();
  const path = join(base, "graph.sqlite");
  try {
    const first = await index(root, path);
    assert.deepEqual(first.report.failed, ["src/bad.ts"]);
    const warm = await index(root, path);
    assert.deepEqual(typescriptPath(warm.report), ["reused"]);
    assert.equal(warm.report.unchanged, 3);
    assert.equal(warm.report.indexed, 0);
    assert.deepEqual(warm.report.failed, ["src/bad.ts"]);
    assert.deepEqual(encodingErrors(warm.report), ["src/bad.ts"]);
    // Every claimed and context file is still read, the undecodable one too.
    assert.equal(warm.reads, first.reads);
    assert.equal(warm.report.links, first.report.links);
    assert.deepEqual(compareRows(storeRows(path), await cold(base, root)), []);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("C-85: changed undecodable bytes and a valid repair are indexed again and equal a cold index", async () => {
  const { base, root } = tree();
  const path = join(base, "graph.sqlite");
  try {
    await index(root, path);
    // A UTF-16LE byte-order mark followed by half a code unit.
    writeFileSync(join(root, "src/bad.ts"), Buffer.from([0xff, 0xfe, 0x00]));
    const changed = await index(root, path);
    assert.equal(changed.report.indexed, 1);
    assert.deepEqual(changed.report.failed, ["src/bad.ts"]);
    assert.deepEqual(compareRows(storeRows(path), await cold(base, root)), []);
    // Unchanged again at the new bytes.
    assert.deepEqual(typescriptPath((await index(root, path)).report), [
      "reused",
    ]);

    writeFileSync(join(root, "src/bad.ts"), "export const repaired = 1;\n");
    const repaired = await index(root, path);
    assert.equal(repaired.report.indexed, 1);
    assert.deepEqual(repaired.report.failed, []);
    assert.deepEqual(encodingErrors(repaired.report), []);
    assert.deepEqual(compareRows(storeRows(path), await cold(base, root)), []);

    // And back to invalid bytes: a new failure, not a stale clean record.
    writeFileSync(join(root, "src/bad.ts"), Buffer.from([0xff]));
    const broken = await index(root, path);
    assert.equal(broken.report.indexed, 1);
    assert.deepEqual(broken.report.failed, ["src/bad.ts"]);
    assert.deepEqual(compareRows(storeRows(path), await cold(base, root)), []);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test(
  "C-85: a read error is never taken for an encoding failure",
  { skip: process.getuid?.() === 0 },
  async () => {
    const { base, root } = tree({ "src/bad.ts": "export const fine = 1;\n" });
    const path = join(base, "graph.sqlite");
    try {
      await index(root, path);
      chmodSync(join(root, "src/bad.ts"), 0o000);
      const first = await index(root, path);
      assert.deepEqual(first.report.failed, ["src/bad.ts"]);
      assert.deepEqual(encodingErrors(first.report), []);
      // An unreadable file has no bytes to compare: it is indexed again on
      // every run, never certified as unchanged.
      const again = await index(root, path);
      assert.equal(again.report.indexed, 1);
      assert.deepEqual(again.report.failed, ["src/bad.ts"]);
      assert.notDeepEqual(typescriptPath(again.report), ["reused"]);
      const stored = new DatabaseSync(path, { readOnly: true });
      try {
        const row = stored
          .prepare(
            "SELECT json_extract(body,'$.hash') AS hash FROM graph_files WHERE path='src/bad.ts'",
          )
          .get();
        assert.equal(row.hash, "");
      } finally {
        stored.close();
      }
      chmodSync(join(root, "src/bad.ts"), 0o644);
      await index(root, path);
      assert.deepEqual(
        compareRows(storeRows(path), await cold(base, root)),
        [],
      );
    } finally {
      chmodSync(join(root, "src/bad.ts"), 0o644);
      rmSync(base, { recursive: true, force: true });
    }
  },
);

test("C-85: a module version change, a context change, a missing completion and an unfinished run are controlled", async () => {
  const { base, root } = tree();
  const path = join(base, "graph.sqlite");
  try {
    await index(root, path);
    // Another TypeScript module version: the stored failure is not its own.
    const bumped = new LanguageRegistry(
      production.modules.map((module) =>
        module.id === "typescript"
          ? { ...module, version: `${module.version}+c85` }
          : module,
      ),
    );
    const other = await index(root, path, bumped);
    assert.ok(other.report.indexed >= 3);
    assert.deepEqual(
      compareRows(storeRows(path), await cold(base, root, bumped)),
      [],
    );
    await index(root, path);

    // A changed context: the failure itself is unchanged and the project is
    // analysed again in full.
    writeFileSync(
      join(root, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { strict: false }, include: ["src"] }),
    );
    const context = await index(root, path);
    assert.deepEqual(context.report.failed, ["src/bad.ts"]);
    assert.deepEqual(compareRows(storeRows(path), await cold(base, root)), []);

    // A missing completion record: reused only because the failure has no
    // stored facts; the result equals a cold index.
    const db = new DatabaseSync(path);
    db.prepare("DELETE FROM graph_meta WHERE key='analysis-complete'").run();
    db.close();
    const rebuilt = await index(root, path);
    assert.deepEqual(rebuilt.report.failed, ["src/bad.ts"]);
    assert.deepEqual(compareRows(storeRows(path), await cold(base, root)), []);

    // An unfinished run's mark: nothing is trusted as unchanged.
    const marked = new DatabaseSync(path);
    marked
      .prepare(
        "INSERT OR REPLACE INTO graph_meta VALUES ('index-run','c85-interrupted')",
      )
      .run();
    marked.close();
    const unfinished = await index(root, path);
    assert.equal(unfinished.report.unchanged, 0);
    assert.deepEqual(unfinished.report.failed, ["src/bad.ts"]);
    assert.deepEqual(compareRows(storeRows(path), await cold(base, root)), []);
    assert.deepEqual(typescriptPath((await index(root, path)).report), [
      "reused",
    ]);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("C-85: concurrent warm runs over an undecodable file leave a store equal to a cold index", async () => {
  const { base, root } = tree();
  const path = join(base, "graph.sqlite");
  try {
    await index(root, path);
    writeFileSync(
      join(root, "src/a.ts"),
      "export function helper(): number {\n  return 2;\n}\n",
    );
    const runs = await Promise.all(
      [0, 1, 2].map(async () => {
        const store = new SqliteGraphStore(path, "fixture");
        try {
          return await indexProject(root, production, store);
        } finally {
          store.close();
        }
      }),
    );
    for (const report of runs) assert.deepEqual(report.failed, ["src/bad.ts"]);
    const settled = await index(root, path);
    assert.deepEqual(settled.report.failed, ["src/bad.ts"]);
    assert.deepEqual(compareRows(storeRows(path), await cold(base, root)), []);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
