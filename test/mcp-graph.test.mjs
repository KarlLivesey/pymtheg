// SPDX-License-Identifier: MIT
// MCP code graph over stdio and the production job manager.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, cp, rm, writeFile, mkdir, access } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { openProjectGraph } from "../dist/storage/graph.js";
import { connect } from "./fixtures/mcp-graph/client.mjs";
import { Worker } from "node:worker_threads";
import { McpServer, InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { registerGraphTools } from "../dist/mcp/graph.js";
import * as graphStore from "../dist/graph/store.js";
import * as graphJobs from "../dist/mcp/graph-jobs.js";

async function project(run) {
  const root = await mkdtemp(join(tmpdir(), "pym-r1c-graph-"));
  let session;
  try {
    await cp(new URL("./fixtures/mcp-graph/mixed/", import.meta.url), root, {
      recursive: true,
    });
    session = await connect(root);
    await run(session, root);
    assert.equal(session.stderr(), "");
  } finally {
    await session?.close();
    await rm(root, { recursive: true, force: true });
  }
}
test("stdio mixed init-free graph: every action, certainty classes, failures, paging and auto-sync; oversized names are clipped, exact details page, and wire responses stay bounded", async () =>
  project(async (s, root) => {
    const index = await s.graph("index");
    assert.equal(index.answer.state, "complete");
    assert.equal(index.answer.failedFiles.items[0].path, "broken/bad.go");
    const failed = await index.page("failed_files");
    assert.equal(failed.total, 1);
    assert.equal(failed.items[0].path, "broken/bad.go");
    assert.ok(failed.items[0].reasons.length);
    assert.equal(index.answer.summary.exitCode, 2);
    await assert.rejects(access(join(root, ".pymtheg/project.json")));
    const status = await s.graph("status");
    assert.equal(status.answer.summary.counts.files, 4);
    const search = await s.graph("search", "leaf");
    const symbols = await search.page("symbols");
    assert.equal(symbols.items.length, 3);
    const middle = await search.page("symbols", { offset: 1, limit: 1 });
    assert.deepEqual(middle.items, [symbols.items[1]]);
    assert.equal(middle.nextOffset, 2);
    const byRef = await search.page("symbols", { ref: symbols.items[1].ref });
    assert.deepEqual(byRef.items, middle.items);
    assert.equal(byRef.nextOffset, null);
    for (const symbol of symbols.items) {
      assert.match(symbol.at, /:\d+:\d+$/);
      assert.match(symbol.ref, /^symbol:[a-f0-9]{64}$/);
    }
    const selected = await s.graph("symbol", "go/code.go:8");
    const leaf = selected.answer.items[0];
    assert.equal(leaf.name, "LeafGo");
    assert.equal(
      (await s.graph("symbol", leaf.ref)).answer.items[0].ref,
      leaf.ref,
    );
    const ambiguous = await s.graph("symbol", "Shared");
    assert.equal(ambiguous.answer.summary.status, "ambiguous");
    assert.equal(ambiguous.answer.items.length, 3);
    const callers = await s.graph("callers", leaf.ref);
    assert.ok(
      callers.answer.items.some(
        (i) =>
          i.type === "caller" &&
          i.name === "MidGo" &&
          i.certainty === "definite",
      ),
    );
    assert.equal(
      (await callers.page("links")).failedFiles.items[0].path,
      "broken/bad.go",
    );
    assert.equal((await callers.page("links")).items[0].certainty, "definite");
    // A call through an interface value calls the interface method; the
    // implementer is not a callee.
    const iface = await s.graph("callers", "Runner.Run");
    assert.equal((await iface.page("links")).items[0].certainty, "definite");
    const implementer = await s.graph("callers", "(A).Run");
    assert.equal((await implementer.page("links")).total, 0);
    const dispatch = await s.graph("callees", "DispatchGo");
    const dispatchLink = (await dispatch.page("links")).items[0];
    assert.equal(dispatchLink.certainty, "definite");
    assert.equal(dispatchLink.targetCount, 0);
    // On the way to the implementer the same call is only possible.
    const towards = await s.graph("path", "DispatchGo", { to: "(A).Run" });
    for (const section of ["links", "possible_callers"])
      assert.deepEqual(
        (await towards.page(section)).items.map((l) => l.certainty),
        ["unresolved"],
        section,
      );
    const possible = await s.graph("callers", "step");
    assert.equal(possible.answer.summary.query.hasPossibleCallers, true);
    const hints = await possible.page("possible_callers");
    assert.ok(
      hints.items.some(
        (l) => l.matchKind === "target-hint" && l.certainty === "unresolved",
      ),
    );
    assert.ok(hints.items.some((l) => l.reasons.length));
    const legend = await possible.page("legend");
    assert.ok(
      legend.items.some(
        (r) =>
          ["reason", "uncertainty"].includes(r.field) &&
          /^It could not be worked out/.test(r.description),
      ),
    );
    const detail = await possible.page("detail", {
      ref: hints.items[0].detailRef,
      limit: 100,
    });
    assert.ok(detail.contentHash);
    assert.equal(detail.offsetUnit, "UTF-16 code units");
    const impact = await s.graph("impact", "LeafGo");
    assert.equal(
      impact.answer.items.filter((i) => i.type === "impact").length,
      2,
    );
    const path = await s.graph("path", "TopGo", { to: "LeafGo" });
    assert.equal(path.answer.summary.query.found, true);
    assert.equal(path.answer.summary.query.certainty, "definite");
    // explore: numbered source, routes among the selected symbols, and
    // callees with their certainty, in one answer.
    const explore = (await s.graph("explore", "TopGo, LeafGo DispatchGo"))
      .answer.explore.text;
    assert.match(explore, /\[definite\] TopGo .* → MidGo .* → LeafGo /);
    assert.match(explore, /^10 {2}func TopGo\(\) \{ MidGo\(\) \}$/m);
    // A call through an interface value: the interface method.
    assert.match(explore, /go\/code\.go:11 → Runner\.Run .*\[definite\]/);
    // implementations: the types implementing an interface, and for its
    // member, their same-named methods; references: every link to a symbol.
    const kinds = (answer, type) =>
      answer.items
        .filter((i) => i.type === type)
        .map((i) => `${i.name} ${i.certainty}`)
        .sort();
    const runner = await s.graph("implementations", "Runner");
    assert.deepEqual(kinds(runner.answer, "implementer"), [
      "A definite",
      "B definite",
    ]);
    const run = await s.graph("implementations", "Runner.Run");
    assert.deepEqual(kinds(run.answer, "override"), [
      "Run definite",
      "Run definite",
    ]);
    const used = await s.graph("references", "LeafGo");
    assert.deepEqual(kinds(used.answer, "reference"), [
      "MidGo definite",
      "code.go definite",
    ]);
    assert.deepEqual(used.answer.summary.query.kindCounts, {
      calls: 1,
      contains: 1,
    });
    // Through other types too (DB-112): Final implements Middle, which
    // extends Base, so Final and its run are Base's.
    await writeFile(
      join(root, "ts/impl.ts"),
      "export interface ShapeBase { run(): void; }\nexport interface ShapeMiddle extends ShapeBase { run(): void; }\nexport class ShapeFinal implements ShapeMiddle { run(): void {} }\nexport class ShapeDirect implements ShapeBase { run(): void {} }\n",
    );
    const shapes = await s.graph("implementations", "ShapeBase");
    assert.deepEqual(kinds(shapes.answer, "implementer"), [
      "ShapeDirect definite",
      "ShapeFinal definite",
      "ShapeMiddle definite",
    ]);
    assert.equal(
      shapes.answer.items.find((i) => i.name === "ShapeFinal").distance,
      2,
    );
    const shapeRuns = await s.graph("implementations", "ShapeBase.run");
    assert.deepEqual(kinds(shapeRuns.answer, "override"), [
      "run definite",
      "run definite",
      "run definite",
    ]);
    // A declaration's doc comment: on its symbol row, and its source from it.
    const tail = await s.graph("explore", "TailGo");
    assert.equal(
      (await tail.page("symbols")).items.find((r) => r.name === "TailGo").doc,
      "TailGo is documented.\nIt ends the fixture.",
    );
    assert.match(
      tail.answer.explore.text,
      /^14 {2}\/\/ TailGo is documented\.$/m,
    );
    const file = await s.graph("file", "go/code.go", { limit: 1 });
    assert.equal(file.answer.summary.truncated, true);
    await writeFile(
      join(root, "go/new.go"),
      "package g\nfunc NewAfterEdit() {}\n",
    );
    const edited = await s.graph("search", "NewAfterEdit");
    assert.equal(edited.answer.summary.sync.mode, "updated");
    assert.equal(edited.answer.items[0].name, "NewAfterEdit");
    await writeFile(
      join(root, "go/new.go"),
      "package g\nfunc Different() {}\n",
    );
    const stale = await s.graph("search", "NewAfterEdit", { noSync: true });
    assert.equal(stale.answer.items[0].name, "NewAfterEdit");
    assert.ok(stale.answer.summary.staleFileCount > 0);
    assert.ok(stale.answer.summary.warnings.includes("stale-files"));
    for (const entry of s.log)
      if (["code_graph", "graph_result"].includes(entry.name))
        assert.ok(entry.bytes <= 65536);
    // Oversized names are explicitly clipped, exact details page, and wire
    // responses stay bounded.
    {
      const names = Array.from(
        { length: 120 },
        (_, i) => `Long${i}_${"x".repeat(3000)}`,
      );
      await writeFile(
        join(root, "ts/long.ts"),
        names.map((name) => `export function ${name}() {}`).join("\n"),
      );
      const q = await s.graph("search", "Long", { limit: 100 });
      assert.equal(q.answer.summary.truncated, true);
      const page = await q.page("symbols", { limit: 100 });
      assert.ok(page.nextOffset);
      assert.ok(page.items.length < 100);
      assert.match(page.items[0].name, /see detail/);
      const detail = await q.page("detail", {
        ref: page.items[0].ref,
        limit: 100,
      });
      assert.equal(detail.nextOffset, 100);
      const more = await q.page("detail", {
        ref: page.items[0].ref,
        offset: detail.nextOffset,
        limit: 100,
      });
      assert.equal(more.contentHash, detail.contentHash);
      const other = await q.page("detail", {
        ref: page.items[1].ref,
        limit: 100,
      });
      assert.notEqual(other.contentHash, detail.contentHash);
      for (const entry of s.log) assert.ok(entry.bytes <= 65536);
    }
  }));

test("bounded CLI and MCP file listings keep top-level declarations ahead of nested functions", async () =>
  project(async (s, root) => {
    const file = "ts/scoped.ts";
    const nested = Array.from(
      { length: 30 },
      (_, i) => `  function nested${i}() {}`,
    ).join("\n");
    await writeFile(
      join(root, file),
      `export class Activity {}\nexport const itWithActivity = 1;\nexport function setup() {\n${nested}\n}\n`,
    );
    // Stable project identity makes the old hash ordering reproducible.
    graphStore.close(openProjectGraph(root, "c3-file-listing"));

    const cli = spawnSync(
      process.execPath,
      [
        "dist/cli/main.js",
        "graph",
        "file",
        file,
        "--root",
        root,
        "--limit",
        "20",
        "--json",
      ],
      { encoding: "utf8" },
    );
    assert.equal(cli.status, 2, cli.stderr); // The mixed fixture has one failed Go file.
    const cliAnswer = JSON.parse(cli.stdout);
    assert.equal(cliAnswer.truncated, true);
    const { answer } = await s.graph("file", file);
    assert.equal(answer.summary.truncated, true);

    for (const symbols of [cliAnswer.data.symbols, answer.items]) {
      assert.equal(symbols.length, 20);
      assert.deepEqual(
        symbols
          .slice(0, 4)
          .map((symbol) => symbol.name)
          .sort(),
        ["Activity", "itWithActivity", "setup", file],
      );
    }
  }));

test("MCP graph jobs are nonblocking, cancellable, bounded, session-owned and confined", async () =>
  project(async (s, root) => {
    const job = await s.call("code_graph", { action: "index", wait: false });
    assert.equal(job.state, "running");
    // The server can service another tool while the worker indexes; no elapsed-time assertion.
    const tools = await s.client.listTools();
    assert.ok(tools.tools.some((t) => t.name === "graph_result"));
    const cancel = await s.raw("graph_result", {
      jobId: job.jobId,
      action: "cancel",
    });
    assert.ok(["cancelled", "complete"].includes(cancel.body.state));
    const unknown = await s.raw("graph_result", {
      jobId: "00000000-0000-4000-8000-000000000000",
    });
    assert.equal(unknown.result.isError, true);
    assert.ok(unknown.body.error.action);
    const bad = await s.raw("code_graph", { action: "path", query: "LeafGo" });
    assert.equal(bad.result.isError, true);
    assert.ok(bad.body.error.message.includes("to"));
    // Finish another run before closing this session, then ensure handles do not transfer.
    const complete = await s.graph("index");
    const other = await connect(root);
    try {
      assert.equal(
        (await other.raw("graph_result", { jobId: complete.jobId })).result
          .isError,
        true,
      );
    } finally {
      await other.close();
    }
  }));

test("graph MCP confines uninitialized subdirectories rather than indexing their parent", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-r1c-boundary-"));
  let s;
  try {
    await mkdir(join(root, ".git"));
    await mkdir(join(root, "child"));
    s = await connect(join(root, "child"));
    const r = await s.raw("code_graph", { action: "index", wait: false });
    assert.equal(r.result.isError, true);
    assert.match(r.body.error.message, /boundary/);
  } finally {
    await s?.close();
    await rm(root, { recursive: true, force: true });
  }
});

/** Production GraphJobs and tools over an in-memory transport; the worker uses the toy registry. */
async function session(run) {
  const root = await mkdtemp(join(tmpdir(), "pym-mcp-library-"));
  await cp(
    new URL("./fixtures/graph-library-targets/", import.meta.url),
    root,
    {
      recursive: true,
    },
  );
  const jobs = graphJobs.createGraphJobs(root, {
    launch: (control) =>
      new Worker(
        new URL("./fixtures/mcp-graph/toy-worker.mjs", import.meta.url),
        {
          workerData: { control },
          stdout: true,
          stderr: true,
        },
      ),
  });
  const server = new McpServer({ name: "library-graph", version: "1" });
  registerGraphTools(server, { graph: jobs });
  const client = new Client({ name: "library-agent", version: "1" });
  const [left, right] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(left);
    await client.connect(right);
    const call = async (args) => {
      const result = await client.callTool({
        name: "code_graph",
        arguments: args,
      });
      let body = result.structuredContent;
      if (body?.state === "running") {
        const waited = await client.callTool({
          name: "graph_result",
          arguments: {
            jobId: body.jobId,
            wait: true,
            section: args.section ?? "answer",
          },
        });
        return {
          isError: waited.isError ?? false,
          body: waited.structuredContent,
        };
      }
      return {
        isError: result.isError ?? false,
        body: body ?? { text: result.content[0].text },
      };
    };
    await run(call);
  } finally {
    await client.close();
    await graphJobs.close(jobs);
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
}
const located = new Set([
  "ref",
  "detailRef",
  "source",
  "at",
  "line",
  "column",
  "endLine",
  "endColumn",
  "range",
  "file",
  "sourceStatus",
  "targetStatus",
  "reasons",
]);
/** A row without its location and reference fields. */
const strip = (row) =>
  Object.fromEntries(Object.entries(row).filter(([key]) => !located.has(key)));

test("MCP code_graph uses: unit, unit and symbol, and argument rules", async () =>
  session(async (call) => {
    assert.equal((await call({ action: "index" })).body.state, "complete");
    const unit = await call({ action: "uses", query: "zod", section: "links" });
    assert.equal(unit.isError, false);
    assert.deepEqual(unit.body.summary.query.classCounts, { library: 2 });
    assert.deepEqual(
      unit.body.items.map(strip).sort((a, b) => (a.kind < b.kind ? -1 : 1)),
      [
        {
          kind: "calls",
          certainty: "library",
          target: null,
          targetName: "zod.string",
          targetCount: 0,
          library: {
            ref: "library:e238bc0bfc0620108b21fe4ed43154516d67b90d35ba24f3e0b9fb31385a539d",
            ecosystem: "npm",
            unit: "zod",
            symbol: "string",
            evidence: "import-binding",
            place: "outside-project",
          },
        },
        {
          kind: "imports",
          certainty: "library",
          target: null,
          targetName: "zod",
          targetCount: 0,
          library: {
            ref: "library:91067ac286c2964801b10009b40334c7c2abda63ced247c6c20a916628210f2e",
            ecosystem: "npm",
            unit: "zod",
            evidence: "import-path",
            place: "outside-project",
          },
        },
      ],
    );
    const symbol = await call({
      action: "uses",
      query: "lodash",
      symbol: "map",
    });
    assert.deepEqual(symbol.body.items, [
      {
        type: "library",
        unit: "lodash",
        symbol: "map",
        place: "outside-project",
      },
    ]);
    assert.deepEqual(symbol.body.summary.query.classCounts, { library: 1 });
    const candidates = await call({
      action: "uses",
      query: "lodash",
      symbol: "map",
      section: "targets",
    });
    assert.deepEqual(
      candidates.body.items.map((row) => row.library?.unit ?? "symbol"),
      ["symbol", "lodash"],
    );

    const misplaced = await call({
      action: "callees",
      query: "main",
      symbol: "map",
    });
    assert.equal(misplaced.isError, true);
    assert.match(misplaced.body.error.message, /symbol is only for uses/);
    const empty = await call({ action: "uses", query: "zod", symbol: "" });
    assert.equal(empty.isError, true);
    assert.match(JSON.stringify(empty.body), /symbol/);
  }));
