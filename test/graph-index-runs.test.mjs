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
  languageRegistry,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import { compareRows, storeRows } from "../scripts/reindex/dump.ts";
import * as graphStore from "../dist/graph/store.js";
import { captureInventory } from "../dist/graph/command-snapshot.js";
import { projectSourceFilter } from "../dist/graph/commands-settings.js";
import { fixedSource } from "../dist/graph/live-inventory.js";
import { graphWork } from "../dist/graph/work.js";

const production = await discoverLanguages();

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
/**
 * Production modules, with one module's analysis (TypeScript by default)
 * pausing at `pause` (once each); with several, each at its own gate.
 */
function pausing(pause, languages = ["typescript"]) {
  return languageRegistry(
    production.modules.map((module) =>
      !languages.includes(module.id)
        ? module
        : {
            ...module,
            async analyze(context) {
              // The analysis is computed from what this run read, then held.
              const results = await module.analyze(context);
              const own =
                languages.length === 1
                  ? pause
                  : [pause[languages.indexOf(module.id)]];
              const held = own.shift();
              if (languages.length > 1)
                pause[languages.indexOf(module.id)] = undefined;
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

test("graph index launched twice at once from the command path: one run is taken over, and its command runs again and completes", async () => {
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
    // Each command ends complete: the run taken over runs again once the
    // other has finished (commands-retry.ts).
    const answers = await Promise.all([runA, runB]);
    assert.deepEqual(
      answers.map((answer) => answer.sync.complete),
      [true, true],
    );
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
    // A project's first index publishes what it has parsed before its
    // analysis, and TypeScript's syntax-only outline: a query meanwhile
    // finds those symbols, marked partial.
    writeFileSync(join(root, "go.mod"), "module example.com/fixture\n");
    writeFileSync(
      join(root, "g.go"),
      "package fixture\n\nfunc Greet() {}\n\nfunc Hi() { Greet() }\n",
    );
    // Enough files that their outlines are read in worker processes, one of
    // them not valid code, which has none.
    const many = Array.from({ length: 70 }, (_, i) => ({
      path: `many/m${i}.ts`,
      text:
        i === 40
          ? "export function ("
          : `export function many${i}() {\n  return hello(${i});\n}\n`,
    }));
    mkdirSync(join(root, "many"));
    for (const { path, text } of many) writeFileSync(join(root, path), text);
    // Each is what an outline in this thread gives, in the order given (none
    // are started where fewer than two fit).
    const typescript = production.modules.find((m) => m.id === "typescript");
    const together = typescript.outlineMany(many, many.length);
    if (together) {
      const outcomes = [];
      for await (const outcome of together) outcomes.push(outcome);
      assert.deepEqual(
        outcomes,
        await Promise.all(
          many.map(async (source) => ({
            result: await typescript.outline(source),
          })),
        ),
      );
      assert.equal(outcomes[40].result, undefined);
    }
    // Go's and TypeScript's analyses are both held.
    const analysing = gate();
    const goAnalysing = gate();
    const first = executeGraph(
      { command: "index", root },
      { registry: pausing([goAnalysing, analysing], ["go", "typescript"]) },
    );
    await goAnalysing.reached;
    // A parsed file's own links are published with it, unresolved: a
    // caller meanwhile is a possible one, never a definite one.
    const callers = await executeGraph({
      command: "callers",
      args: ["Greet"],
      root,
      noSync: true,
    });
    assert.ok(callers.partial);
    assert.deepEqual(callers.data.links, []);
    assert.deepEqual(
      callers.data.possibleCallers.map((call) => call.targetName),
      ["Greet"],
    );
    goAnalysing.open();
    await analysing.reached;
    const early = await executeGraph({
      command: "search",
      args: ["Greet"],
      root,
      noSync: true,
    });
    assert.equal(early.status, "incomplete");
    assert.ok(early.partial);
    assert.deepEqual(
      early.data.matches.map((symbol) => symbol.name),
      ["Greet"],
    );
    const outlined = await executeGraph({
      command: "search",
      args: ["hello"],
      root,
      noSync: true,
    });
    assert.deepEqual(
      outlined.data.matches.map((symbol) => [symbol.name, symbol.status]),
      [["hello", "partial"]],
    );
    const last = await executeGraph({
      command: "search",
      args: ["many69"],
      root,
      noSync: true,
    });
    assert.deepEqual(
      last.data.matches.map((symbol) => [symbol.name, symbol.status]),
      [["many69", "partial"]],
    );
    // The outline's call sites too: b.ts's call of hello is a possible
    // caller, never a definite one.
    const outlinedCallers = await executeGraph({
      command: "callers",
      args: ["hello"],
      root,
      noSync: true,
    });
    assert.ok(outlinedCallers.partial);
    assert.deepEqual(outlinedCallers.data.links, []);
    assert.deepEqual(
      outlinedCallers.data.possibleCallers.map((call) => [
        call.file,
        call.targetName,
      ]),
      [
        ...many
          .filter((_, i) => i !== 40)
          .map(({ path }) => [path, "hello"])
          .sort(([x], [y]) => (x < y ? -1 : 1)),
        ["src/b.ts", "hello"],
      ],
    );
    analysing.open();
    assert.equal((await first).sync.complete, true);
    // Analysis wrote the file whole: the same symbol, now from analysis.
    const analysed = await executeGraph({
      command: "search",
      args: ["hello"],
      root,
      noSync: true,
    });
    assert.deepEqual(
      analysed.data.matches.map((symbol) => [symbol.id, symbol.status]),
      [[outlined.data.matches[0].id, "clean"]],
    );
    const analysedCallers = await executeGraph({
      command: "callers",
      args: ["hello"],
      root,
      noSync: true,
    });
    assert.deepEqual(
      analysedCallers.data.links.map((call) => [call.file, call.targetName]),
      [["src/b.ts", "hello"]],
    );
    assert.deepEqual(analysedCallers.data.possibleCallers, []);
    // A query on an auto-sync snapshot keeps what it derived (the parsed
    // completion, the ignore rules, the fingerprint) for the next query on
    // the same snapshot and store; a new snapshot derives its parts again.
    const listing = { discovered: 0, unclaimed: [], ignoredSymlinks: [] };
    const snapshot = {
      files: await captureInventory(
        root,
        production,
        new AbortController().signal,
        listing,
        await projectSourceFilter(root),
      ),
      unclaimed: listing.unclaimed,
      ignoredSymlinks: listing.ignoredSymlinks,
      notices: 0,
      epoch: "fixture",
    };
    const counter = new Int32Array(new SharedArrayBuffer(4));
    const ask = (taken) =>
      executeGraph(
        { command: "search", args: ["hello"], root, noSync: true },
        { inventory: fixedSource(taken, counter) },
      );
    const kept = () =>
      ["checkpoint", "filter", "fingerprint"].map(
        (part) => graphWork.counts[`query.kept.${part}`] ?? 0,
      );
    const fresh = await ask(snapshot);
    const [checkpoints, filters, fingerprints] = kept();
    const again = await ask(snapshot);
    assert.equal(again.sync.complete, true);
    assert.deepEqual(again.data, fresh.data);
    const [checkpoints2, filters2, fingerprints2] = kept();
    assert.ok(checkpoints2 > checkpoints && filters2 > filters);
    assert.ok(fingerprints2 > fingerprints);
    const reused = graphWork.counts["record.chunks.reused"] ?? 0;
    await ask({ ...snapshot, notices: 1 });
    assert.equal(kept()[1], filters2);
    // A new snapshot's fingerprint reuses the record's chunk hashes; under
    // the test suite each reuse is checked against a full computation.
    assert.ok(graphWork.counts["record.chunks.reused"] > reused);
    // That record is shared with every reader, which cannot change it: a
    // row changed through it would keep its old hash in the next
    // fingerprint.
    const reader = graphStore.openSqliteGraphStore(
      join(root, ".pymtheg/rebuildable/graph.sqlite"),
    );
    try {
      const record = graphStore.graphCommandState(reader);
      assert.throws(() => {
        record.inventory[0].hash = "changed";
      }, TypeError);
    } finally {
      graphStore.close(reader);
    }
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
