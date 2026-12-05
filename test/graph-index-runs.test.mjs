// SPDX-License-Identifier: MIT
// C-22: two index runs on one store. Each run owns the store's index-run
// mark from its first write; a run that another run has overtaken writes
// nothing more and says so, and the store only becomes complete through a
// run that started from a state it fully re-analysed. The interleavings are
// forced by gates inside the TypeScript module's analysis (no timing).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { executeGraph } from "../dist/graph/commands.js";
import {
  discoverLanguages,
  indexProject,
  LanguageRegistry,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import { compareRows, storeRows } from "../scripts/reindex/dump.mjs";
import * as graphStore from "../dist/graph/store.js";

const production = await discoverLanguages();
const taken = /Another graph index run started on this store and took it over/;

/** A gate: `wait()` blocks until `open()`; `reached` resolves on arrival. */
function gate() {
  let open, arrive;
  const opened = new Promise((resolve) => (open = resolve));
  const reached = new Promise((resolve) => (arrive = resolve));
  return {
    open,
    reached,
    async wait() {
      arrive();
      await opened;
    },
  };
}
/** Production modules, with one module's analysis (TypeScript by default) pausing at `pause` (once). */
function pausing(pause, language = "typescript") {
  return new LanguageRegistry(
    production.modules.map((module) =>
      module.id !== language
        ? module
        : {
            ...module,
            async analyze(context) {
              // The analysis is computed from what this run read, then held.
              const results = await module.analyze(context);
              const held = pause.shift();
              if (held) await held.wait();
              return results;
            },
          },
    ),
  );
}
const a = `export function hello(): string {
  return "hello";
}

export function gone(): number {
  return 1;
}
`;
const files = {
  "package.json": JSON.stringify({ name: "fixture", private: true }),
  "tsconfig.json": JSON.stringify({
    compilerOptions: { strict: true },
    include: ["src"],
  }),
  "src/a.ts": a,
  "src/b.ts":
    'import { hello, gone } from "./a";\n\nexport const b = hello() + gone();\n',
};
function project() {
  const base = mkdtempSync(join(tmpdir(), "c22-runs-"));
  const root = join(base, "tree");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return { base, root, graph: join(base, "graph.sqlite") };
}
async function cold(base, root, projectId) {
  const path = join(base, `cold-${Math.random().toString(36).slice(2)}.sqlite`);
  const store = openSqliteGraphStore(path, projectId);
  try {
    await indexProject(root, production, graphStore.graphStorage(store));
  } finally {
    graphStore.close(store);
  }
  return storeRows(path);
}

test("graph index launched twice at once from the command path: one completes, the other ends with a clear message", async () => {
  const { base, root } = project();
  try {
    // Two cold indexes of a project with no graph yet, as two CLI or MCP
    // commands: the first holds its analysis until the second has started.
    const heldA = gate();
    const heldB = gate();
    const runA = executeGraph(
      { command: "index", root },
      { registry: pausing([heldA]) },
    );
    await heldA.reached;
    const runB = executeGraph(
      { command: "index", root },
      { registry: pausing([heldB]) },
    );
    await heldB.reached;
    heldA.open();
    heldB.open();
    const [first, second] = await Promise.allSettled([runA, runB]);
    const outcomes = [first, second].map((item) => item.status).sort();
    assert.deepEqual(outcomes, ["fulfilled", "rejected"]);
    const loser = [first, second].find((item) => item.status === "rejected");
    assert.match(loser.reason.message, taken);
    assert.doesNotMatch(loser.reason.message, /UNIQUE|constraint/i);
    // The next command reports a complete graph equal to a cold index.
    const next = await executeGraph({ command: "index", root });
    assert.equal(next.sync.complete, true);
    const graph = join(root, ".pymtheg/rebuildable/graph.sqlite");
    assert.deepEqual(
      compareRows(
        storeRows(graph),
        await cold(base, root, storeRows(graph).project[0]),
      ),
      [],
    );
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

// A read-only status and a query that does not sync do not stop a run.
test("a status and a no-sync query by other connections do not stop a run", async () => {
  const { base, root } = project();
  try {
    assert.equal(
      (await executeGraph({ command: "index", root })).sync.complete,
      true,
    );
    writeFileSync(join(root, "src/a.ts"), "// moved\n" + a);
    const held = gate();
    const run = executeGraph(
      { command: "index", root },
      { registry: pausing([held]) },
    );
    await held.reached;
    const graph = join(root, ".pymtheg/rebuildable/graph.sqlite");
    assert.equal(
      (await executeGraph({ command: "status", root })).sync.complete,
      false,
    );
    await executeGraph({
      command: "search",
      args: ["hello"],
      root,
      noSync: true,
    });
    held.open();
    const answer = await run;
    assert.equal(answer.sync.complete, true);
    assert.deepEqual(
      compareRows(
        storeRows(graph),
        await cold(base, root, storeRows(graph).project[0]),
      ),
      [],
    );
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
