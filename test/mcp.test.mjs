// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import {
  mkdtemp,
  writeFile,
  readFile,
  realpath,
  rm,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { reportGuide } from "../dist/mcp/report-words.js";
import * as agentWorkspace from "../dist/mcp/workspace.js";
import {
  changePlanVersion,
  planReadHooks,
} from "../dist/architecture/plan-versions-store.js";
import { initializeWorkspace } from "../dist/project/workspace.js";
async function fixture(fn, modern = false, plugins = []) {
  const root = await mkdtemp(join(tmpdir(), "pym-mcp-"));
  const original =
    "op save(value: Nat) -> Unit; flow main() -> Unit { call save(true); }";
  await writeFile(join(root, "main.pym"), original);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      resolve("dist/cli/main.js"),
      "mcp",
      root,
      ...plugins.flatMap((p) => ["--plugin", p]),
    ],
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr?.on("data", (b) => {
    stderr += b;
  });
  const client = new Client(
    { name: "pym-acceptance", version: "1.0" },
    modern ? { versionNegotiation: { mode: { pin: "2026-07-28" } } } : {},
  );
  // The server process's own close, held from the moment it starts: the
  // client may give up on it (close() stops waiting after a while, and a
  // failed connect clears it), but its files are written until it closes.
  let gone;
  const start = transport.start.bind(transport);
  transport.start = async () => {
    await start();
    const child = transport._process;
    assert.ok(child, "the SDK's stdio transport keeps its child as _process");
    gone = new Promise((done) => child.once("close", done));
  };
  try {
    await client.connect(transport);
    await fn(client, root, original);
    assert.equal(stderr, "");
  } finally {
    await client.close();
    await gone;
    await rm(root, { recursive: true, force: true });
  }
}
const call = async (c, name, args = {}) => {
  const result = await c.callTool({ name, arguments: args });
  assert.equal(result.isError, undefined, JSON.stringify(result));
  return result.structuredContent ?? JSON.parse(result.content[0].text);
};
test("one MCP session: source targets before an architecture store; discovery and check-fix-recheck preserve disk and evidence; every installed language target and no executable plugin path; old results stay source-scoped; verify needs no integration; summaries count replayed failures; a replay-confirmed bad input clears after a buffer-only fix; malformed UTF-8 and escaped paths are refused", async () =>
  fixture(async (client, root, original) => {
    // agents can browse checked source targets before an architecture store exists.
    {
      const page = await call(client, "read_architecture", {
        section: "source_contracts",
        query: "save",
      });
      assert.equal(page.total, 1);
      assert.equal(page.items[0].id, "source:main.pym#save");
      assert.equal(page.items[0].file, "main.pym");
      const detail = await call(client, "read_architecture", {
        section: "source_contract",
        id: "source:main.pym#save",
        sourceSnapshotId: page.snapshotId,
      });
      assert.equal(detail.current.symbolId, "main.pym#save");
      assert.match(detail.current.source, /op save\(value: Nat\)/);
      await writeFile(join(root, "main.pym"), "op replacement() -> Unit;");
      const old = await call(client, "read_architecture", {
        section: "source_contracts",
        query: "save",
        sourceSnapshotId: page.snapshotId,
      });
      assert.equal(old.total, 1);
      const current = await call(client, "read_architecture", {
        section: "source_contracts",
        query: "replacement",
      });
      assert.equal(current.total, 1);
      const { access } = await import("node:fs/promises");
      await assert.rejects(access(join(root, ".pymtheg/shared")));
    }
    // real MCP discovery and check-fix-recheck preserve disk and evidence.
    await writeFile(join(root, "main.pym"), original);
    {
      const tools = await client.listTools();
      assert.ok(tools.tools.some((t) => t.name === "check_design"));
      const resources = await client.listResources();
      assert.ok(
        resources.resources.some((r) => r.uri === "pymtheg://language/guide"),
      );
      const plan = tools.tools.find((t) => t.name === "plan_versions");
      const uri = "pymtheg://plan/guide";
      assert.ok(plan.description.includes(uri));
      assert.ok(resources.resources.some((r) => r.uri === uri));
      const reference = await client.readResource({ uri });
      assert.equal(
        reference.contents[0].text,
        // How to report is one text, for the guide and for the tool.
        (await readFile("docs/plan-guide.md", "utf8")).replace(
          "<!-- write-report -->",
          reportGuide,
        ),
      );
      const guide = await client.readResource({
        uri: "pymtheg://language/guide",
      });
      assert.match(guide.contents[0].text, /Result/);
      const project = await call(client, "project_info");
      assert.equal(project.files[0].path, "main.pym");
      const bad = await call(client, "check_design", { file: "main.pym" });
      assert.equal(bad.findings.errors, 1);
      assert.equal(bad.results.counterexamples, 0);
      assert.ok(bad.results.structuralFindings > 0);
      const details = await call(client, "read_run", {
        runId: bad.runId,
        section: "findings",
      });
      assert.equal(details.items[0].code, "T002");
      assert.ok(details.items[0].related.length);
      assert.equal(
        details.items[0].title,
        "Here a Nat is needed, and this is a Bool",
      );
      assert.equal(details.items[0].location.line, 1);
      // What is there only for another fault says so to an agent.
      const resting = await call(client, "check_design", {
        file: "main.pym",
        buffers: {
          "main.pym":
            "op read() -> Unit cost calls exact 1; flow main() -> Unit budget calls <= 2 { call raed(); }",
        },
      });
      const both = await call(client, "read_run", {
        runId: resting.runId,
        section: "findings",
      });
      assert.deepEqual(
        both.items.map(({ code, follows }) => [code, follows]),
        [
          ["N002", undefined],
          ["K006", true],
        ],
      );
      assert.ok(
        details.items[0].relatedLocations[0].excerpt.includes("op save"),
      );
      const related = await call(client, "read_run", {
        runId: bad.runId,
        section: "findings",
        findingIndex: 0,
        limit: 1,
      });
      assert.equal(related.finding.why, details.items[0].why);
      assert.deepEqual(
        related.items,
        details.items[0].relatedLocations.slice(0, 1),
      );
      const properties = await call(client, "read_run", {
        runId: bad.runId,
        section: "properties",
      });
      const invalid = properties.items.find((p) =>
        p.diagnostics.some((d) => d.code === "T002"),
      );
      assert.ok(invalid.propertyId.startsWith("main.pym#"));
      assert.equal(invalid.diagnostics[0].span.file, "main.pym");
      assert.equal(invalid.diagnostics[0].related[0].file, "main.pym");
      const selected = await call(client, "read_run", {
        runId: bad.runId,
        section: "properties",
        propertyId: invalid.propertyId,
      });
      assert.equal(selected.total, 1);
      assert.equal(selected.items[0].propertyId, invalid.propertyId);
      const partial = await call(client, "emit_scaffold", {
        runId: bad.runId,
        mode: "contracts",
      });
      assert.equal(partial.baseline.complete, false);
      assert.match(partial.baseline.meaning, /Partial contract baseline/);
      assert.ok(
        partial.symbols.every(
          (symbol) =>
            symbol.symbolId.startsWith("main.pym#") &&
            symbol.span.file === "main.pym",
        ),
      );
      const good = await call(client, "check_design", {
        file: "main.pym",
        buffers: { "main.pym": original.replace("save(true)", "save(1)") },
      });
      assert.equal(good.findings.errors, 0);
      assert.notEqual(good.snapshotId, bad.snapshotId);
      assert.equal(await readFile(join(root, "main.pym"), "utf8"), original);
      assert.equal(
        (await call(client, "read_run", { runId: bad.runId })).findings.errors,
        1,
      );
    }
    // MCP emits all installed language targets without allowing executable plugin paths.
    {
      const checked = await call(client, "check_design", {
        file: "main.pym",
        buffers: { "main.pym": original.replace("save(true)", "save(1)") },
      });
      for (const target of ["typescript", "rust", "go"]) {
        const output = await call(client, "emit_scaffold", {
          runId: checked.runId,
          target,
        });
        assert.equal(output.format, target);
        assert.equal(output.implementation, "fail-fast");
        assert.ok(output.source.length);
      }
      const refused = await client.callTool({
        name: "emit_scaffold",
        arguments: {
          runId: checked.runId,
          target: "go",
          plugin: "/tmp/unsafe.mjs",
        },
      });
      assert.equal(refused.isError, true);
    }
    // old MCP results remain source-scoped after a file edit.
    {
      const source = "flow main() -> Unit { assert true; }";
      await writeFile(join(root, "main.pym"), source);
      const run = await call(client, "check_design", { file: "main.pym" });
      assert.equal(run.exitStatus, 0);
      await writeFile(join(root, "main.pym"), source + "\n// external edit");
      const reread = await call(client, "read_run", { runId: run.runId });
      assert.equal(reread.snapshotId, run.snapshotId);
      assert.deepEqual(reread.session.staleFiles, ["main.pym"]);
      assert.equal(reread.exitStatus, 2);
      assert.deepEqual(reread.results, run.results);
      await writeFile(join(root, "main.pym"), original);
    }
    // MCP verify needs no installed integration and still reports an unsupported design slice.
    {
      // A refused request names the settings to fix before any run starts.
      const mixed = await client.callTool({
        name: "explore_behaviour",
        arguments: { method: "verify", scenario: "small", file: "main.pym" },
      });
      assert.equal(mixed.isError, true);
      const error = mixed.structuredContent.error;
      assert.equal(error.code, "invalid-input");
      assert.deepEqual(error.fields, ["file"]);
      assert.equal(error.committed, false);
      const missing = await client.callTool({
        name: "explore_behaviour",
        arguments: { method: "verify", file: "main.pym" },
      });
      assert.deepEqual(missing.structuredContent.error.fields, ["entry"]);
      // Another declaration's open result does not decide verify's status.
      const source =
        'flow main(n: Nat) -> Unit requires n > 0 { assert n > 0; } rule later(n: Nat) -> Bool = unknown "decide later";';
      const verified = await call(client, "explore_behaviour", {
        file: "main.pym",
        buffers: { "main.pym": source },
        entry: "main",
        scope: { inputs: { n: ["0", "1", "2"] } },
        method: "verify",
      });
      assert.equal(verified.exitStatus, 0);
      assert.equal(verified.coverage.feasibleInputTuples, 2);
      assert.equal(verified.results.behaviour.modelsExplored, 1);
      assert.equal(verified.results.behaviour.assertionGroups, 1);
      assert.equal(verified.results.behaviour.otherFlowChecks, 1);
      assert.equal(verified.results.behaviour.stateDomainChecks, 1);
      const retained = await call(client, "read_run", {
        runId: verified.runId,
        section: "properties",
      });
      const behaviour = retained.items.filter(
        (p) => p.analysisKind === "behaviour",
      );
      assert.ok(behaviour.length > 0);
      assert.equal(
        verified.results.byMethod.finite_model_check,
        behaviour.length,
      );
      const { coverage } = verified;
      assert.equal(coverage.method, "finite_model_check");
      assert.equal(
        coverage.configurationHash,
        behaviour[0].scope.configurationHash,
      );
      assert.equal(
        coverage.distinctStates,
        behaviour[0].measurements.distinctStates,
      );
      assert.deepEqual(coverage.assumptions, behaviour[0].assumptions);
      assert.ok(
        behaviour.every(
          (p) =>
            p.completion === "complete" &&
            p.outcome === "no_counterexample" &&
            p.method === "finite_model_check",
        ),
        JSON.stringify(retained.items),
      );
      const unsupported = await call(client, "explore_behaviour", {
        file: "main.pym",
        buffers: {
          "main.pym":
            "op send() -> Unit effects(remote.Queue); flow main() -> Unit effects(remote.Queue) { call send(); assert true; }",
        },
        entry: "main",
        method: "simulate",
      });
      assert.equal(unsupported.exitStatus, 2);
      assert.equal(unsupported.coverage.distinctStates, null);
      assert.equal(unsupported.results.behaviour.modelsExplored, 0);
      assert.equal(unsupported.results.behaviour.backendIssues, 1);
      assert.ok(unsupported.results.unresolved > 0);
    }
    // Replayed failures count as counterexamples and use project-relative locations.
    {
      await writeFile(
        join(root, "main.pym"),
        `op r(q: Int) -> Unit requires q > 0;
flow first(x: Int) -> Unit { call r(0); call r(x); return unit; }
flow second(x: Int) -> Int requires x > 0 ensures result > 0 { return -1; }
flow read(xs: List<Nat>) -> Nat { return xs[0]; }`,
      );
      const run = await call(client, "check_design", { file: "main.pym" });
      const properties = await call(client, "read_run", {
        runId: run.runId,
        section: "properties",
      });
      const replayed = properties.items.filter(
        (p) =>
          p.witnessValidation === "source_replayed" &&
          p.outcome === "counterexample",
      );
      assert.equal(replayed.length, 3);
      assert.equal(run.results.counterexamples, 3);
      assert.equal(run.results.structuralFindings, 0);
      const candidate = properties.items.find(
        (p) => p.witnessOrDerivation?.kind === "candidate-call-arguments",
      );
      assert.equal(candidate.witnessValidation, "unvalidated");
      assert.equal(
        candidate.witnessOrDerivation.candidates[0].precondition.file,
        "main.pym",
      );
      for (const property of replayed) {
        const example = property.witnessOrDerivation.examples[0];
        assert.match(example.entry, /^main\.pym#/);
        assert.equal(example.condition.file, "main.pym");
        if (example.call) assert.equal(example.call.file, "main.pym");
      }
    }
    // agent findings include a replay-confirmed bad input and clear it after a guarded buffer-only fix.
    {
      const source =
        "op charge(amount: Nat) -> Unit requires amount > 0; flow checkout(total: Nat) -> Unit { call charge(total); return unit; }";
      await writeFile(join(root, "main.pym"), source);
      const pending = await call(client, "check_design", { file: "main.pym" });
      const findings = await call(client, "read_run", {
        runId: pending.runId,
        section: "findings",
      });
      const review = findings.items.find((d) => d.code === "C004");
      assert.ok(review);
      assert.match(review.message, /source inputs.*total.*0.*replayed/);
      const properties = await call(client, "read_run", {
        runId: pending.runId,
        section: "properties",
      });
      const property = properties.items.find(
        (p) => p.witnessValidation === "source_replayed",
      );
      const example = property.witnessOrDerivation.examples[0];
      assert.equal(example.entry, "main.pym#checkout");
      const page = await call(client, "read_run", {
        runId: pending.runId,
        section: "replay_examples",
        propertyId: property.propertyId,
      });
      assert.deepEqual(page.items, [
        { propertyId: property.propertyId, index: 0, example },
      ]);
      const replay = await call(client, "try_inputs", {
        runId: pending.runId,
        entry: page.items[0].example.entry,
        inputs: page.items[0].example.inputs,
      });
      assert.equal(replay.result.completion, "violated");
      assert.deepEqual(
        await call(client, "try_inputs", {
          runId: pending.runId,
          example: { propertyId: property.propertyId, index: 0 },
        }),
        replay,
      );
      const fixed = await call(client, "check_design", {
        file: "main.pym",
        buffers: {
          "main.pym": source.replace(
            "call charge(total);",
            "if total == 0 { return unit; } call charge(total);",
          ),
        },
      });
      const clean = await call(client, "read_run", {
        runId: fixed.runId,
        section: "findings",
      });
      assert.equal(
        clean.items.some((d) => d.code === "C004"),
        false,
      );
      const retained = await call(client, "read_run", {
        runId: pending.runId,
        section: "findings",
      });
      assert.ok(retained.items.some((d) => d.code === "C004"));
      assert.equal(await readFile(join(root, "main.pym"), "utf8"), source);
    }
    // MCP source reads refuse malformed UTF-8 without returning replacement text.
    {
      const bytes = Buffer.concat([
        Buffer.from("// "),
        Buffer.from([0xc3, 0x28]),
        Buffer.from("\n"),
      ]);
      await writeFile(join(root, "main.pym"), bytes);
      const response = await client.callTool({
        name: "read_source",
        arguments: { file: "main.pym" },
      });
      assert.equal(response.isError, true, JSON.stringify(response));
      assert.match(JSON.stringify(response.content), /not valid UTF-8/);
      assert.deepEqual(await readFile(join(root, "main.pym")), bytes);
    }
    // MCP refuses escaped paths and invalid tool arguments.
    {
      await symlink("/tmp", join(root, "escape"));
      for (const file of ["../outside.pym", "escape/outside.pym"]) {
        const r = await client.callTool({
          name: "check_design",
          arguments: { file },
        });
        assert.equal(r.isError, true);
      }
      const invalid = await client.callTool({
        name: "check_design",
        arguments: { file: 12 },
      });
      assert.equal(invalid.isError, true);
      assert.match(invalid.content[0].text, /invalid|validation|string/i);
    }
  }));
test("modern MCP discovery supports scaffolds and preserves incomplete independent results", async () =>
  fixture(async (client, root) => {
    await initializeWorkspace(root);
    const source =
      'flow unfinished() -> Unit { unknown "payment decision"; } rule ready(n: Nat) -> Bool = n > 0;';
    const run = await call(client, "check_design", {
      file: "main.pym",
      buffers: { "main.pym": source },
    });
    assert.ok(run.results.unresolved > 0);
    assert.ok(
      run.results.unresolvedClaims.some(
        (c) =>
          c.propertyId === "main.pym#unfinished/types-effects-outcomes" &&
          c.reason,
      ),
    );
    const properties = await call(client, "read_run", {
      runId: run.runId,
      section: "properties",
    });
    assert.ok(
      properties.items.some(
        (p) =>
          p.propertyId.endsWith("#ready/types-effects-outcomes") &&
          p.outcome === "established",
      ),
    );
    assert.ok(
      properties.items.some(
        (p) =>
          p.propertyId.endsWith("#unfinished/types-effects-outcomes") &&
          p.completion === "incomplete",
      ),
    );
    const contractOnly = await call(client, "emit_scaffold", {
      runId: run.runId,
      mode: "contracts",
    });
    assert.equal(contractOnly.implementation, "declarations");
    assert.match(contractOnly.source, /interface PymthegContracts/);
    assert.equal(
      contractOnly.contractManifest.schema,
      "pymtheg.contract-manifest/v1",
    );
    const generated = await call(client, "emit_scaffold", { runId: run.runId });
    assert.equal(generated.implementation, "fail-fast");
    assert.match(generated.source, /function ready/);
    assert.ok(!generated.omitted.some((d) => d.name === "unfinished"));
    assert.match(generated.source, /function unfinished/);
    assert.match(generated.source, /Open decision/);
    // An initialised project keeps every run: after 14 more checks, the
    // first reads back by its ID with the same results.
    const first = await Promise.all(
      ["summary", "properties", "findings"].map((section) =>
        call(client, "read_run", { runId: run.runId, section }),
      ),
    );
    for (let i = 0; i < 14; i++)
      await call(client, "check_design", { file: "main.pym" });
    const kept = await call(client, "project_info");
    assert.equal(kept.keptRuns, 15);
    assert.ok(!kept.runIds.includes(run.runId));
    const older = await call(client, "project_info", {
      inventoryId: kept.inventoryId,
      section: "runs",
      offset: 10,
    });
    assert.equal(older.runIds.at(-1), run.runId);
    assert.equal(older.nextOffset, null);
    assert.deepEqual(
      await Promise.all(
        ["summary", "properties", "findings"].map((section) =>
          call(client, "read_run", { runId: run.runId, section }),
        ),
      ),
      first,
    );
  }, true));
test("MCP cancellation reaches the production CPU-worker coordinator", async () => {
  const { InMemoryTransport } = await import("@modelcontextprotocol/server");
  const { createAgentServer } = await import("../dist/mcp/server.js");
  const { analyseInWorker } = await import("../dist/cli/coordinator.js");
  const { pathToFileURL } = await import("node:url");
  const root = await mkdtemp(join(tmpdir(), "pym-mcp-cancel-"));
  await writeFile(join(root, "main.pym"), "flow main() -> Unit {}");
  const worker = join(root, "busy.mjs");
  await writeFile(
    worker,
    // Like the production worker, it takes its job when started or, as a
    // pre-started spare, from its first message; then it never finishes.
    `import {parentPort} from 'node:worker_threads';import {workerJob} from ${JSON.stringify(pathToFileURL(join(process.cwd(), "dist/shared/worker-job.js")).href)};await workerJob();parentPort.postMessage({kind:'snapshot',value:{id:'controlled',sources:[],diagnostics:[],measurements:{bytes:0,files:0,tokens:0,parses:0}}});while(true){}`,
  );
  let observed = 0;
  const workspace = agentWorkspace.createAgentWorkspace(root, (options) => {
    options.signal.addEventListener("abort", () => observed++, {
      once: true,
    });
    return analyseInWorker({ ...options, workerURL: pathToFileURL(worker) });
  });
  const server = createAgentServer(workspace),
    client = new Client({ name: "cancel-test", version: "1" }),
    [left, right] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(left);
    await client.connect(right);
    // The first request starts its own thread; the second takes the spare
    // started after it. Each cancelled run settles only once its spinning
    // thread is terminated.
    for (const round of [1, 2]) {
      const controller = new AbortController();
      let ready = false;
      const request = client.callTool(
        { name: "check_design", arguments: { file: "main.pym" } },
        {
          signal: controller.signal,
          onprogress: () => {
            ready = true;
            controller.abort();
          },
        },
      );
      await assert.rejects(request);
      await agentWorkspace.waitForIdle(workspace);
      assert.equal(ready, true);
      assert.equal(observed, round);
      assert.equal(workspace.spares.taken, round - 1);
    }
    const project = await call(client, "project_info");
    assert.equal(project.runIds.length, 2);
    for (const runId of project.runIds) {
      const result = await call(client, "read_run", { runId });
      assert.equal(result.session.state, "Cancelled");
      assert.equal(result.exitStatus, 130);
    }
    // One read_architecture answer comes from one revision: a save landing
    // between its record and the statuses read for it is read again whole.
    await call(client, "plan_versions", {
      action: "start",
      id: "v1",
      trust: "source-only",
      items: [{ item: "F1", title: "Before", kind: "function" }],
    });
    const hooked = await realpath(root);
    planReadHooks.set(hooked, async () => {
      planReadHooks.delete(hooked);
      await changePlanVersion({
        root,
        action: "plan",
        items: [{ item: "F1", title: "After" }],
      });
    });
    let record;
    try {
      record = await call(client, "read_architecture", {
        section: "record",
        id: "plan:F1",
      });
    } finally {
      planReadHooks.delete(hooked);
    }
    assert.equal(record.entity.name, "After");
    assert.equal(
      record.revision,
      (await call(client, "read_architecture", { section: "summary" }))
        .revision,
    );
    // A links add saves in its worker, which watches nothing: the save's
    // files are registered with this server's watch through it, so their
    // notices are taken as its own and the read after the add is vouched
    // for rather than checked in full. The first link, which makes the
    // links folder, is added before the watch starts, so the check the
    // watch vouches from has read that folder.
    const { setVouchClock, vouchedChecks, vouchedReads, ownNoticesTaken } =
      await import("../dist/architecture/design-vouch.js");
    const { until } = await import("./until.ts");
    // project_info says whether the shared design files hold the store's
    // revision. With nothing watching the folder it walks it; while the
    // folder's watch vouches for it, as a read takes that word, it does not.
    const { designFilesHooks } = await import(
      "../dist/architecture/design-report.js"
    );
    await writeFile(
      join(root, "f1.ts"),
      "export function after() {}\nexport function later() {}\n",
    );
    // One wait ends after a while with the job still running: asked again.
    const links = async (args) => {
      let answer = await call(client, "requirement_links", {
        ...args,
        wait: true,
      });
      while (answer.state === "running")
        answer = await call(client, "link_result", {
          jobId: answer.jobId,
          wait: true,
        });
      assert.equal(answer.state, "complete", JSON.stringify(answer));
    };
    const add = (selector) =>
      links({ action: "add", record: "plan:F1", selector });
    // A links read's worker checks the design folder itself unless this
    // server's watch vouches for it.
    const listChecks = async () => {
      await links({ action: "list" });
      return [...workspace.links.jobs.values()].at(-1).designChecks;
    };
    await add("after");
    assert.ok((await listChecks()) > 0);
    let scans = designFilesHooks.scans;
    assert.equal((await call(client, "project_info")).designFiles, undefined);
    assert.equal(designFilesHooks.scans, scans + 1);
    await agentWorkspace.watchDesignFolder(workspace);
    // A stopped clock: the vouch is never too old to take.
    const restoreClock = setVouchClock(() => 0);
    try {
      await call(client, "read_architecture", { section: "summary" });
      assert.equal(await listChecks(), 0);
      scans = designFilesHooks.scans;
      assert.equal((await call(client, "project_info")).designFiles, undefined);
      assert.equal(designFilesHooks.scans, scans);
      const [checks, reads, taken] = [
        vouchedChecks(hooked),
        vouchedReads(hooked),
        ownNoticesTaken(hooked),
      ];
      await add("later");
      // A hang backstop, counted in polls: the save's notices arrive.
      let polls = 0;
      await until(() => ownNoticesTaken(hooked) > taken || ++polls > 30_000);
      assert.ok(ownNoticesTaken(hooked) > taken, "no notice taken as own");
      await call(client, "read_architecture", { section: "summary" });
      assert.equal(vouchedChecks(hooked), checks);
      assert.ok(vouchedReads(hooked) > reads);
    } finally {
      restoreClock();
    }
  } finally {
    await agentWorkspace.close(workspace);
    await client.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
