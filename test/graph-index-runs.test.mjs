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
import { formatGraph } from "../dist/cli/graph.js";
import { executeGraph } from "../dist/graph/commands.js";
import { createGraphView } from "../dist/mcp/graph-view.js";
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
import { statistics } from "../dist/graph/languages/typescript/index.js";
import { projectModel } from "../dist/graph/languages/typescript/project.js";
import { sharedAnswers } from "../dist/graph/languages/typescript/project-host.js";
import { liveChildGroups } from "../dist/backends/child-groups.js";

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

test("graph index launched twice at once from the command path: the second waits for the first; without the lock one run is taken over and runs again; both complete", async () => {
  for (const indexLock of [true, false]) {
    const { base, root } = project();
    try {
      // Two cold indexes of a project with no graph yet, as two CLI or MCP
      // commands: the first holds its analysis until the second has started.
      const heldA = gate();
      const heldB = gate();
      const told = gate();
      const runA = executeGraph(
        { command: "index", root },
        { registry: pausing([heldA]), indexLock },
      );
      await heldA.reached;
      const runB = executeGraph(
        { command: "index", root },
        {
          registry: pausing([heldB]),
          indexLock,
          progress: ({ message }) => message && told.open(),
        },
      );
      await (indexLock ? told.wait() : heldB.reached);
      heldA.open();
      heldB.open();
      // Each command ends complete: the run taken over runs again once the
      // other has finished (commands-retry.ts).
      const answers = await Promise.all([runA, runB]);
      assert.deepEqual(
        answers.map((answer) => answer.sync.complete),
        [true, true],
      );
      // Two queries at once after an edit: one makes the index, the other
      // waits for it and answers from the same graph.
      if (indexLock) {
        writeFileSync(join(root, "src/c.ts"), "export const later = 1;\n");
        const [making, waits] = [gate(), gate()];
        const query = (options) =>
          executeGraph({ command: "search", args: ["later"], root }, options);
        const one = query({ registry: pausing([making]) });
        await making.reached;
        const two = query({
          registry: production,
          progress: ({ message }) => message && waits.open(),
        });
        await waits.wait();
        making.open();
        const asked = await Promise.all([one, two]);
        assert.deepEqual(
          asked.map(({ sync, data }) => [
            sync.mode,
            sync.complete,
            data.matches.map(({ name }) => name),
          ]),
          [
            ["updated", true, ["later"]],
            ["unchanged", true, ["later"]],
          ],
        );
      }
      // The next command reports a complete graph equal to a cold index.
      const next = await executeGraph({ command: "index", root });
      assert.equal(next.sync.complete, true);
      const graph = join(root, ".pymtheg/rebuildable/code-graph.sqlite");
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
    // The outlines are read in worker processes, as a large project's are
    // (in this one where fewer than two fit), one file not valid code.
    const large = { files: 500, characters: 4_000_000 };
    const typescript = production.modules.find((m) => m.id === "typescript");
    const names = Array.from({ length: 24 }, (_, i) => `many${10 + i}`);
    const sources = names.map((name, i) => ({
      path: `many/f${10 + i}.ts`,
      text: i === 4 ? "export function (" : `export const ${name} = Date();\n`,
    }));
    // JavaScript whose module names the outlines' parse decides for the
    // analysis: its own, uncertain, a bundler's, and in invalid code.
    const scripts = [
      "function f(module, exports) { return module(exports); }\n",
      "eval(input); require('./f10');\n",
      "import './f10';\nif (module.hot) require('./f11');\n",
      "const require = 1; function (\n",
    ].map((text, i) => ({ path: `many/s${i}.js`, text }));
    sources.push(...scripts);
    mkdirSync(join(root, "many"));
    for (const { path, text } of sources) writeFileSync(join(root, path), text);
    const runState = new Map();
    const together = typescript.outlineMany(
      sources,
      large,
      undefined,
      runState,
    );
    if (together) {
      // Each as an outline in this thread gives it, in the order given.
      const outcomes = [];
      for await (const outcome of together) outcomes.push(outcome.result);
      const alone = sources.map((source) => typescript.outline(source));
      assert.deepEqual(outcomes, await Promise.all(alone));
      assert.equal(outcomes[4], undefined);
      // A model given them reads none of these scripts and has the same names.
      const [kept] = runState.values();
      assert.deepEqual(
        [...kept.keys()],
        scripts.map(({ path }) => path),
      );
      const before = statistics.outlinedNames;
      const model = (names) => {
        const { renames, renameErrors } = projectModel(
          sources.map((source) => ({ ...source, hash: source.text })),
          [],
          ...Array(5),
          names,
        );
        return { renames, renameErrors };
      };
      const given = model(kept);
      assert.equal(statistics.outlinedNames - before, scripts.length);
      assert.equal(given.renames.size, scripts.length);
      assert.deepEqual(given, model());
    }
    // A project starts from the files another program parsed, and lets go of
    // them once it is analysed.
    {
      const model = projectModel(
        [{ path: "a.ts", text: "export {};\n", hash: "a" }],
        [],
      );
      const [group] = model.groups;
      const parses = new Map();
      const answers = { ...sharedAnswers(), parses };
      model.startFrom(group, answers);
      model.host(group);
      assert.equal(model.parses.previous, parses);
      model.finished(group);
      model.host(group);
      assert.notEqual(model.parses.previous, parses);
    }
    // Go's and TypeScript's analyses are both held.
    const analysing = gate();
    const goAnalysing = gate();
    const gated = pausing([goAnalysing, analysing], ["go", "typescript"]);
    // The workers end as the tenth file is read, once one of them has
    // answered: of two workers' eight files in flight, at most eight more
    // are handed out for answers already on their way.
    function* endingWorkers(files) {
      let read = 0;
      for (const file of files) {
        if (++read === 10)
          for (const pid of liveChildGroups()) process.kill(pid, "SIGKILL");
        yield file;
      }
    }
    const registry = languageRegistry(
      gated.modules.map((module) => ({
        ...module,
        ...(module.outlineMany && {
          outlineMany: (files, _size, signal, runState) =>
            module.outlineMany(endingWorkers(files), large, signal, runState),
        }),
      })),
    );
    const first = executeGraph({ command: "index", root }, { registry });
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
    // A worker answered one of the first two files; every file not handed to
    // a worker before they ended (hello's too) is outlined in this process.
    const published = async (name) =>
      (
        await executeGraph({
          command: "search",
          args: [name],
          root,
          noSync: true,
        })
      ).data.matches.map((symbol) => [symbol.name, symbol.status]);
    const [one, two] = [await published(names[0]), await published(names[1])];
    assert.ok(one.length + two.length >= 1);
    for (const name of names.slice(18))
      assert.deepEqual(await published(name), [[name, "partial"]]);
    // The outline's call sites too: b.ts's call of hello is a possible
    // caller, never a definite one.
    const outlinedCallers = await executeGraph({
      command: "callers",
      args: ["hello"],
      root,
      noSync: true,
    });
    assert.ok(outlinedCallers.partial);
    // One line says so, in place of a warning for each thing that is missing.
    // Some files here give no outline.
    const { warnings } = outlinedCallers;
    assert.deepEqual(
      warnings.map(({ code }) => code),
      ["syntax-only"],
    );
    const said = warnings[0].message;
    assert.match(
      said,
      /^Not checked yet: the first index has not finished\. Names and source are complete but for \d+ files not read yet or changed since: a name that is not found may be there; callers are matched by name\.$/,
    );
    const text = formatGraph(outlinedCallers);
    assert.match(text, /\n1 calls of this name, not checked yet:\n/);
    assert.doesNotMatch(text, /unresolved|definite|Sync: disabled/);
    assert.deepEqual(createGraphView(outlinedCallers).summary.next, [
      `${said} code_graph status says when it has (summary.sync.autoSync gives the reason when none can run).`,
    ]);
    assert.deepEqual(outlinedCallers.data.links, []);
    assert.deepEqual(
      outlinedCallers.data.possibleCallers.map((call) => [
        call.file,
        call.targetName,
      ]),
      [["src/b.ts", "hello"]],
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
      join(root, ".pymtheg/rebuildable/code-graph.sqlite"),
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
    const graph = join(root, ".pymtheg/rebuildable/code-graph.sqlite");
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
