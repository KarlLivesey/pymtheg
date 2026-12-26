// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import {
  appendFile,
  mkdtemp,
  cp,
  rm,
  writeFile,
  readFile,
  readdir,
  mkdir,
  stat,
} from "node:fs/promises";
import { tmpdir, totalmem } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { executeGraph } from "../dist/graph/commands.js";
import { graphWork, resetGraphWork } from "../dist/graph/work.js";
import { formatGraph } from "../dist/cli/graph.js";
import {
  discoverLanguages,
  indexProject,
  languageRegistry,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import * as graphStore from "../dist/graph/store.js";
import {
  groupLimits,
  macMemory,
  memoryWatch,
  roomToSwap,
} from "../dist/graph/usable-memory.js";
import { enoughFor } from "../dist/graph/languages/rust/toolchain-memory.js";
import { storeRows } from "../scripts/reindex/dump.ts";

async function project(run) {
  const scratch = await mkdtemp(join(tmpdir(), "pymtheg-graph-command-"));
  const root = join(scratch, "project");
  await cp(new URL("./fixtures/graph-command/mixed/", import.meta.url), root, {
    recursive: true,
  });
  try {
    await run(root);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
/**
 * Rust's and TypeScript's analyses run at the same time where memory holds
 * both (indexer-overlap.ts): the rows, errors and progress are those of one
 * after the other, on a first index, after an edit in each language, and
 * when one language fails.
 */
async function overlapping(source) {
  const base = await mkdtemp(join(tmpdir(), "pymtheg-graph-overlap-"));
  const root = join(base, "project");
  await cp(source, root, {
    recursive: true,
    filter: (path) => !path.includes(".pymtheg"),
  });
  const { modules } = await discoverLanguages();
  const withRust = (analyze) =>
    languageRegistry(
      modules.map((module) =>
        module.id === "rust"
          ? { ...module, analyze: (context) => analyze(module, context) }
          : module,
      ),
    );
  const { signal } = new AbortController();
  /** Indexes into the named store with room for that many heaps; rows and
   * errors. */
  const indexed = async (name, heaps, registry) => {
    process.env.PYMTHEG_TEST_OVERLAP_HEAPS = heaps;
    resetGraphWork();
    const path = join(base, `${name}-${heaps}.sqlite`);
    const store = openSqliteGraphStore(path, "overlap");
    try {
      const { analysisErrors, resolutionErrors, analysisPaths } =
        await indexProject(root, registry, graphStore.graphStorage(store), {
          signal,
        });
      const together = graphWork.counts["index.overlap.modules"] ?? 0;
      return {
        together,
        result: {
          rows: storeRows(path),
          analysisErrors,
          resolutionErrors,
          analysisPaths,
        },
      };
    } finally {
      graphStore.close(store);
    }
  };
  const same = async (name, registry, first) => {
    const alone = await indexed(name, "1", registry);
    const beside = await indexed(name, "8", registry);
    assert.deepEqual([alone.together, beside.together], [0, first ? 2 : 0]);
    // A container's limit counts, however much the host has free.
    if (first) assert.equal((await indexed(name, "8:1", registry)).together, 0);
    assert.deepEqual(beside.result, alone.result);
    return beside.result;
  };
  try {
    const production = languageRegistry(modules);
    await same("edited", production, true);
    for (const [path, text] of [
      ["src/lib.rs", "pub fn added_rust() {}\n"],
      ["ts/code.ts", "export function addedTs() {}\n"],
      ["go/code.go", "\nfunc AddedGo() {}\n"],
    ]) {
      await appendFile(join(root, path), text);
      await same("edited", production, false);
    }
    const failed = await same(
      "failed",
      withRust(async () => {
        throw Error("no Rust today");
      }),
      true,
    );
    assert.deepEqual(failed.analysisErrors, [
      { module: "rust", message: "no Rust today" },
    ]);
    assert.ok(failed.rows.symbols.some((row) => /addedTs/.test(row)));
    // What a Mac can give (its own figures, 7 GB): the pages it can drop,
    // though few are free, and nothing once it says it is short of memory.
    const mac = (free, file, purgeable, level) =>
      macMemory((command) =>
        command.endsWith("vm_stat")
          ? `Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: ${free}.\nPages purgeable: ${purgeable}.\nFile-backed pages: ${file}.\n`
          : `${level}\n`,
      );
    assert.equal(mac(1000, 200_000, 500, 1), 201_500 * 16384);
    assert.equal(mac(90_000, 30_000, 500, 4), 0);
    // Without an answer about the pressure, only what is free is sure.
    const most = 2 ** 40;
    assert.ok(mac(most, 0, 0, 1) > totalmem());
    assert.ok(mac(most, 0, 0, "") <= totalmem());
    // A container's limit, in both versions of control groups: files that
    // are only cached there are not in use.
    const [limit, stat] = [1e6, "active_file 200\ninactive_file 100\n"];
    const v2 = "/sys/fs/cgroup/a";
    const v1 = "/sys/fs/cgroup/memory/a";
    for (const files of [
      {
        "/proc/self/cgroup": "0::/a\n",
        [`${v2}/memory.max`]: `${limit}\n`,
        [`${v2}/memory.current`]: "900\n",
        [`${v2}/memory.stat`]: stat,
      },
      {
        "/proc/self/cgroup": "4:cpu:/b\n3:memory:/a\n0::/\n",
        [`${v1}/memory.limit_in_bytes`]: `${limit}\n`,
        [`${v1}/memory.usage_in_bytes`]: "900\n",
        [`${v1}/memory.stat`]: stat.replace(/^/gm, "total_"),
      },
    ])
      assert.deepEqual(
        groupLimits((path) => files[path] ?? assert.fail(path)),
        [{ limit, used: 600 }],
      );
    // Over a swap file it goes on, while a tenth of that is left, and of what
    // a container may use of it.
    const swap = (left, more = {}, size = 4e6) =>
      roomToSwap(
        0,
        (path) =>
          ({
            "/proc/meminfo": `SwapTotal: ${size} kB\nSwapFree: ${left} kB\n`,
            ...more,
          })[path] ?? "",
        "linux",
      );
    const share = (used) => ({
      "/proc/self/cgroup": "0::/a\n",
      [`${v2}/memory.swap.max`]: "3000000000\n",
      [`${v2}/memory.swap.current`]: `${used}\n`,
    });
    assert.deepEqual(
      [
        ...[swap(1e6), swap(3e5), swap(0, {}, 0)],
        ...[swap(2e6, share(1e9)), swap(2e6, share(2.8e9))],
        ...[roomToSwap(1e8, undefined, "darwin")],
        ...[roomToSwap(0, undefined, "darwin")],
      ],
      [true, false, false, true, false, true, false],
    );
    // A run is ended while there is room for all else, the last of two that
    // began. One that a server makes by itself waits for what it needs, or
    // for no amount.
    let left = 3;
    const noSwap = () => false;
    const first = memoryWatch(() => left, 1, noSwap);
    const watch = memoryWatch(() => left, 1, noSwap);
    const stopped = once(watch.signal, "abort");
    left = 0.5;
    await stopped;
    left = 3;
    assert.equal(first.end(), undefined);
    assert.deepEqual([watch.had, watch.end()], [3, 0.5]);
    assert.deepEqual(
      [
        // Another program took the memory, or had it before, or had it twice;
        // it used up all there is; cargo was at work.
        { had: 8, took: 0.5 },
        { had: 4, took: 1.8 },
        { had: 4, took: 3.2 },
        { had: 4, took: 3.2, times: 2 },
        { had: 9, took: 7.2 },
        { had: 4 },
        { had: 0.5 },
      ].map((short) => enoughFor(short, 10, 1)),
      [2, 4, 4, 7.4, undefined, 4, 1.25],
    );
    // Rust's analysis is held until TypeScript's has ended: progress then
    // names Rust's again, and the thread still awaits a module's promise.
    process.env.PYMTHEG_TEST_OVERLAP_HEAPS = "8";
    const progress = [];
    const calls = [];
    let release;
    const typescriptEnded = new Promise((resolve) => (release = resolve));
    const complete = await executeGraph(
      { command: "index", root },
      {
        signal,
        registry: withRust(async (module, context) => {
          await typescriptEnded;
          return module.analyze(context);
        }),
        onModuleCall: (inside) => calls.push(inside),
        progress: (event) => {
          progress.push({ ...event, call: calls.length });
          const { phase, module, done, total } = event;
          if (phase !== "analyze" || module !== "typescript" || done < total)
            return;
          setImmediate(release);
        },
      },
    );
    assert.equal(complete.sync.complete, true);
    const ended = progress.findLastIndex(
      ({ phase, module }) => phase === "analyze" && module === "typescript",
    );
    const { call, ...next } = progress[ended + 1];
    assert.deepEqual(next, {
      phase: "analyze",
      module: "rust",
      done: 0,
      total: 1,
    });
    assert.equal(calls[call - 1], "awaiting");
  } finally {
    delete process.env.PYMTHEG_TEST_OVERLAP_HEAPS;
    await rm(base, { recursive: true, force: true });
  }
}
const cli = (root, ...args) => {
  const run = spawnSync(
    process.execPath,
    ["dist/cli/main.js", "graph", ...args, "--root", root],
    { encoding: "utf8" },
  );
  assert.ok([0, 1, 2, 3].includes(run.status), run.stderr);
  return run;
};
const broken = (answer) => {
  assert.deepEqual(
    answer.failedFiles.map((f) => f.path),
    ["broken/bad.go"],
  );
  assert.ok(answer.failedFiles[0].reason.length > 0);
  assert.ok(
    answer.warnings.some(
      (w) => w.code === "failed-files" && w.files.includes("broken/bad.go"),
    ),
  );
};

test("mixed graph commands expose exact selections, certainty, failed files and JSON/text for every subcommand; bounds never make a result definite; queries sync content changes, and no-sync and status report them", async () => {
  await project(async (root) => {
    const progress = [];
    const index = await executeGraph(
      { command: "index", root },
      { progress: (p) => progress.push(p) },
    );
    broken(index);
    assert.deepEqual(
      index.modules.map((m) => [m.id, m.files]),
      [
        ["go", 2],
        ["rust", 1],
        ["typescript", 1],
      ],
    );
    for (const m of index.modules)
      assert.deepEqual(m.indexedVersions, [m.version]);
    assert.ok(index.counts.symbols > 0);
    assert.equal(index.counts.failed, 1);
    assert.equal(typeof index.sync.durationMs, "number"); // field presence only; timings are observations
    assert.ok(
      progress.some(
        (p) => p.phase === "parse" && p.done > 0 && p.total >= p.done,
      ),
    );
    for (const [language, phase] of [
      ["go", "check-links"],
      ["rust", "check-links"],
      ["typescript", "resolve-links"],
    ]) {
      const checking = progress.filter(
        (p) => p.phase === phase && p.module === language,
      );
      assert.equal(checking[0]?.done, 0);
      assert.ok(checking.some((p) => p.done > 0 && p.done < p.total));
      assert.equal(checking.at(-1)?.done, checking[0]?.total);
    }
    // TypeScript resolves without file records. The test suite can replay
    // resolution with all symbols, so check each start and finish.
    const resolving = progress.filter(
      (p) => p.phase === "resolve" && p.module === "typescript",
    );
    assert.ok(resolving.length > 0 && resolving.length % 2 === 0);
    for (const [i, p] of resolving.entries()) {
      assert.equal(p.total, index.counts.files);
      assert.equal(p.done, i % 2 === 0 ? 0 : p.total);
    }
    assert.ok(
      progress.some((p) => p.phase === "complete" && p.done === p.total),
    );
    await overlapping(root);
    const run = (command, ...args) => executeGraph({ command, args, root });
    const status = await run("status");
    broken(status);
    assert.deepEqual(status.modules, index.modules);
    assert.deepEqual(status.counts, index.counts);
    assert.deepEqual(status.staleFiles, []);
    const search = await run("search", "Leaf");
    broken(search);
    assert.deepEqual(search.data.matches.map((s) => s.name).sort(), [
      "LeafGo",
      "LeafTs",
      "leaf_rust",
    ]);
    const selected = await run("symbol", "LeafGo");
    broken(selected);
    assert.equal(selected.data.symbol.file, "go/code.go");
    const id = selected.data.symbol.id;
    assert.equal((await run("symbol", id)).data.symbol.id, id);
    const ambiguous = await run("symbol", "Shared");
    broken(ambiguous);
    assert.equal(ambiguous.status, "ambiguous");
    assert.equal(ambiguous.data.inputs[0].matches.length, 3);
    const callers = await run("callers", "LeafGo");
    broken(callers);
    assert.equal(
      callers.data.links.find((l) => l.source.name === "MidGo").certainty,
      "definite",
    );
    const callees = await run("callees", "MidGo");
    broken(callees);
    assert.equal(
      callees.data.links.find((l) => l.target?.name === "LeafGo").certainty,
      "definite",
    );
    // A call through an interface value calls the interface method.
    const dispatch = await run("callees", "DispatchGo");
    broken(dispatch);
    assert.equal(dispatch.data.links[0].certainty, "definite");
    assert.equal(dispatch.data.links[0].target.identity, "Runner.Run");
    const unknown = await run("callees", "UnknownGo");
    broken(unknown);
    assert.equal(unknown.data.links[0].certainty, "unresolved");
    assert.equal(unknown.data.links[0].target, null);
    const path = await run("path", "TopGo", "LeafGo");
    broken(path);
    assert.equal(path.data.found, true);
    assert.equal(path.data.certainty, "definite");
    assert.deepEqual(
      path.data.symbols.map((s) => s.name),
      ["TopGo", "MidGo", "LeafGo"],
    );
    const impact = await run("impact", "LeafGo");
    broken(impact);
    assert.deepEqual(impact.data.callers.map((s) => s.symbol.name).sort(), [
      "MidGo",
      "TopGo",
    ]);
    assert.equal(impact.data.depth, 5);
    const file = await run("file", "go/code.go");
    broken(file);
    assert.ok(file.data.symbols.some((s) => s.name === "LeafGo"));
    assert.ok(file.data.links.some((l) => l.certainty === "unresolved"));
    // In written order, not by link id: a limited preview is the first.
    const written = file.data.links.map((l) => [l.line, l.column]);
    assert.ok(written.length > 1);
    assert.deepEqual(
      written,
      [...written].sort((x, y) => x[0] - y[0] || x[1] - y[1]),
    );
    // Every subcommand's JSON answer and its text (formatGraph, which the
    // CLI prints) name the failed file; the CLI itself is run for an index
    // (progress on stderr) and a query, in JSON and in text.
    const shapes = (command, response, text) => {
      assert.equal(response.schema, "pymtheg.graph/v1");
      broken(response);
      assert.equal(response.command, command);
      assert.match(text, /Failed files \(1\):/);
      assert.match(text, /broken\/bad.go/);
      assert.match(text, new RegExp(`Graph ${command}:`));
    };
    for (const [command, ...args] of [
      ["index"],
      ["status"],
      ["search", "Leaf"],
      ["symbol", "Shared"],
      ["callers", "LeafGo"],
      ["callees", "DispatchGo"],
      ["path", "TopGo", "LeafGo"],
      ["impact", "LeafGo"],
      ["file", "go/code.go"],
    ]) {
      const response = await run(command, ...args);
      shapes(command, response, formatGraph(response));
    }
    for (const [command, ...args] of [["index"], ["callers", "LeafGo"]]) {
      const json = cli(root, command, ...args, "--json");
      if (command === "index")
        assert.match(json.stderr, /graph (inventory|parse|complete).*\d+\/\d+/);
      shapes(
        command,
        JSON.parse(json.stdout),
        cli(root, command, ...args).stdout,
      );
    }
    // Bounds never turn unresolved calls or a bounded absence into a
    // definite result.
    {
      const bounded = await executeGraph({
        command: "path",
        args: ["TopGo", "LeafGo"],
        root,
        depth: 1,
      });
      assert.equal(bounded.data.found, false);
      assert.equal(bounded.status, "bounded");
      assert.equal(bounded.truncated, true);
      assert.equal(bounded.data.depth, 1);
      assert.equal(bounded.data.searchIncomplete, undefined);
      // An implementer is reached through `implements`, not as a callee.
      const possible = await executeGraph({
        command: "path",
        args: ["DispatchGo", "(A).Run"],
        root,
      });
      assert.equal(possible.data.found, false);
      const impact = await executeGraph({
        command: "impact",
        args: ["LeafGo"],
        root,
        depth: 1,
      });
      assert.equal(impact.truncated, true);
      assert.deepEqual(
        impact.data.callers.map((c) => c.symbol.name),
        ["MidGo"],
      );
      const ambiguity = await executeGraph({
        command: "symbol",
        args: ["Shared"],
        root,
        limit: 1,
      });
      assert.equal(ambiguity.status, "ambiguous");
      assert.equal(ambiguity.truncated, true);
      assert.equal(ambiguity.data.inputs[0].matches.length, 1);
      const tinyPath = await executeGraph({
        command: "path",
        args: ["TopGo", "LeafGo"],
        root,
        limit: 1,
      });
      // A small result limit bounds what is returned, not the route search.
      assert.equal(tinyPath.data.found, true);
      assert.ok(tinyPath.data.observedLinks.length <= 1);
      assert.ok(tinyPath.data.visited <= tinyPath.data.maxNodes);
      const search = await executeGraph({
        command: "search",
        args: [""],
        root,
        limit: 1,
      });
      assert.equal(search.truncated, true);
      assert.equal(search.data.matches.length, 1);
    }
    // Queries sync content changes; no-sync and status report hashes,
    // additions, removals, context and version changes.
    {
      await executeGraph({ command: "index", root });
      const path = join(root, "go/code.go");
      const before = await stat(path);
      const source = await readFile(path, "utf8");
      await writeFile(path, source.replace("LeafGo", "NewGo!")); // same byte length, invalid syntax
      const fs = await import("node:fs/promises");
      await fs.utimes(path, before.atime, before.mtime);
      const stale = await executeGraph({
        command: "symbol",
        args: ["LeafGo"],
        root,
        noSync: true,
      });
      assert.ok(stale.staleFiles.some((f) => f.path === "go/code.go"));
      assert.equal(stale.data.symbol.name, "LeafGo");
      await writeFile(path, source.replaceAll("LeafGo", "NewGoX"));
      resetGraphWork();
      const fresh = await executeGraph({
        command: "symbol",
        args: ["NewGoX"],
        root,
      });
      assert.equal(fresh.sync.mode, "updated");
      // Only Go's input changed: TypeScript keeps its analysis without
      // reading its input. Rust runs: its lock is derived (no Cargo.lock),
      // which only its own run can check.
      const { counts } = graphWork;
      // The run reads the edited file and the three context files, no
      // other: the command's own listing has hashed the rest.
      assert.equal(counts["index.filesRead"], 4);
      assert.deepEqual(
        ["go", "rust", "typescript"].map((id) => [
          counts[`analyze.${id}.unchanged`] ?? 0,
          `analyze.${id}.inputFiles` in counts,
        ]),
        [
          [0, true],
          [0, true],
          [1, false],
        ],
      );
      assert.equal(fresh.data.symbol.name, "NewGoX");
      assert.deepEqual(fresh.staleFiles, []);
      await writeFile(
        join(root, "ts/extra.ts"),
        "export function Added() {}\n",
      );
      await rm(join(root, "src/lib.rs"));
      await writeFile(
        join(root, "go.mod"),
        "module example.com/new\n\ngo 1.23\n",
      );
      const status = await executeGraph({ command: "status", root });
      assert.ok(
        status.staleFiles.some(
          (f) => f.path === "ts/extra.ts" && f.change === "added",
        ),
      );
      assert.ok(
        status.staleFiles.some(
          (f) => f.path === "src/lib.rs" && f.change === "removed",
        ),
      );
      assert.ok(
        status.staleFiles.some(
          (f) => f.path === "go.mod" && f.change === "context",
        ),
      );
      assert.equal(status.sync.mode, "status");
      // In a Git work tree, ignored files leave the graph, as do graph.exclude patterns.
      await mkdir(join(root, ".git"));
      await writeFile(join(root, ".gitignore"), "/ts/extra.ts\n");
      await writeFile(
        join(root, ".pymtheg/settings.json"),
        JSON.stringify({
          version: 1,
          scenarios: {},
          graph: { exclude: ["broken/"] },
        }),
      );
      const filtered = await executeGraph({ command: "index", root });
      assert.deepEqual(filtered.failedFiles, []);
      assert.equal(filtered.counts.failed, 0);
      assert.equal(filtered.counts.files, 2);
      const added = await executeGraph({
        command: "search",
        args: ["Added"],
        root,
      });
      assert.deepEqual(added.data.matches, []);
      // A config that Git ignores is read where another names it, with what it
      // names in turn, and the index is complete with it.
      const files = {
        ".gitignore": "/ts/extra.ts\n.gen/\n",
        "named/tsconfig.json": '{"extends":"./.gen/tsconfig.json"}',
        "named/.gen/tsconfig.json": '{"extends":"./base.json"}',
        "named/.gen/base.json":
          '{"compilerOptions":{"paths":{"$lib/*":["../lib/*"]}}}',
        "named/.gen/.env": "KEY=hidden\n",
        "named/lib/f.ts": "export function namedF() {}\n",
        "named/use.ts": 'import { namedF } from "$lib/f";\nnamedF();\n',
      };
      for (const [path, text] of Object.entries(files)) {
        await mkdir(dirname(join(root, path)), { recursive: true });
        await writeFile(join(root, path), text);
      }
      for (const [command, args = []] of [
        ["index"],
        ["status"],
        ["index"],
        ["callers", ["namedF"]],
      ]) {
        const reply = await executeGraph({ command, args, root });
        const about = JSON.stringify([command, reply.warnings]);
        assert.equal(reply.exitCode, 0, about);
        assert.equal(reply.sync.complete, true, about);
        assert.deepEqual(reply.staleFiles, [], about);
        if (command === "callers")
          assert.match(JSON.stringify(reply.data), /named\/use\.ts/);
      }
      // A file that is no `.json` is not read: it can hold secrets.
      await writeFile(
        join(root, "named/.gen/tsconfig.json"),
        '{"extends":["./base.json","./.env"]}',
      );
      for (const command of ["index", "status"]) {
        const reply = await executeGraph({ command, root });
        assert.equal(reply.sync.complete, true, command);
        assert.deepEqual(reply.staleFiles, [], command);
      }
      const store = openSqliteGraphStore(
        join(root, ".pymtheg/rebuildable/code-graph.sqlite"),
        undefined,
        { readOnly: true },
      );
      try {
        const paths = graphStore.contexts(store).map(({ path }) => path);
        for (const [name, read] of [
          ["tsconfig.json", true],
          ["base.json", true],
          [".env", false],
        ])
          assert.equal(paths.includes(`named/.gen/${name}`), read, name);
      } finally {
        graphStore.close(store);
      }
      // Git ignores it no more: it is recorded as any other.
      await writeFile(join(root, ".gitignore"), "/ts/extra.ts\n");
      const plain = await executeGraph({ command: "sync", root });
      assert.equal(plain.sync.complete, true);
      const again = openSqliteGraphStore(
        join(root, ".pymtheg/rebuildable/code-graph.sqlite"),
        undefined,
        { readOnly: true },
      );
      try {
        const named = graphStore
          .contexts(again)
          .find(({ path }) => path === "named/.gen/tsconfig.json");
        assert.equal(named.ignored, undefined);
      } finally {
        graphStore.close(again);
      }
    }
  });
});

test("missing index is read-only for status/no-sync; legacy state is ignored and invalid CLI invocations are explicit JSON errors", async () => {
  await project(async (root) => {
    const status = await executeGraph({ command: "status", root });
    assert.equal(status.indexExists, false);
    await assert.rejects(stat(join(root, ".pymtheg")), { code: "ENOENT" });
    const noSync = await executeGraph({
      command: "search",
      args: ["Leaf"],
      root,
      noSync: true,
    });
    assert.equal(noSync.indexExists, false);
    assert.equal(noSync.data, null);
    assert.equal(cli(root, "search", "Leaf", "--no-sync", "--json").status, 2);
    assert.equal(cli(root, "search", "--json").status, 3);
    assert.equal(
      JSON.parse(cli(root, "bad-command", "--json").stdout).status,
      "error",
    );
    await mkdir(join(root, ".pymtheg-architecture"));
    const result = cli(root, "index", "--json");
    assert.equal(result.status, 2); // Deliberately malformed mixed fixture, not a legacy refusal.
    const indexed = JSON.parse(result.stdout);
    assert.equal(indexed.status, "incomplete");
    assert.equal(indexed.indexExists, true);
    broken(indexed);
    assert.deepEqual(await readdir(join(root, ".pymtheg-architecture")), []);
  });
});
