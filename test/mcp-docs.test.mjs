// SPDX-License-Identifier: MIT
// MCP documentation, guide and schemas: every documented call runs as written.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  chmod,
  mkdtemp,
  writeFile,
  rm,
  readFile,
  mkdir,
  readdir,
  symlink,
  truncate,
} from "node:fs/promises";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { initializeWorkspace } from "../dist/project/workspace.js";
import { connect } from "./fixtures/mcp-graph/client.mjs";
import { execFileSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import Ajv2020Module from "ajv/dist/2020.js";

const machine =
  "machine Counter { state n: Nat in 0..2 = 0; event add when n < 2 { n = n + 1; } event reset when n > 2 { n = 0; } invariant bounded = n <= 2; }";
const good = machine + "\nflow next(n: Nat) -> Nat { return n + 1; }\n";
test("MCP-only design loop: ordinary source edits, diagnostic/hint, check, try without runId, verify and simulate", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-r1c-design-"));
  let s;
  try {
    await initializeWorkspace(root, "MCP design loop");
    s = await connect(root);
    await writeFile(
      join(root, "counter.pym"),
      good.replace("n + 1; }\n", "n - 1; }\n"),
    );
    const bad = await s.call("check_design", { file: "counter.pym" });
    assert.ok(bad.findings.errors > 0);
    const findings = await s.call("read_run", {
      runId: bad.runId,
      section: "findings",
    });
    assert.ok(findings.items.some((d) => d.code === "T002"));
    assert.match(JSON.stringify(findings.items), /Nat|natural/);
    assert.ok(findings.items.some((d) => d.nextStep));
    const invalid = await s.call("try_inputs", {
      file: "counter.pym",
      entry: "next",
      inputs: { n: "1" },
    });
    assert.equal(invalid.result.completion, "incomplete");
    await writeFile(join(root, "counter.pym"), good);
    const checked = await s.call("check_design", { file: "counter.pym" });
    assert.equal(checked.exitStatus, 0);
    const trial = await s.call("try_inputs", {
      file: "counter.pym",
      entry: "next",
      inputs: { n: "41" },
    });
    assert.equal(trial.result.completion, "complete");
    assert.equal(String(trial.result.output), "42");
    const old = await s.call("try_inputs", {
      runId: checked.runId,
      entry: "next",
      inputs: { n: "9" },
    });
    assert.equal(String(old.result.output), "10");
    const overlay = await s.call("try_inputs", {
      file: "unsaved.pym",
      buffers: { "unsaved.pym": "flow twice(n: Nat) -> Nat { return n + n; }" },
      entry: "twice",
      inputs: { n: "3" },
    });
    assert.equal(String(overlay.result.output), "6");
    await writeFile(
      join(root, "contract.pym"),
      "op charge(n: Nat) -> Unit requires n > 0; flow pay(n: Nat) -> Unit { call charge(n); return unit; }",
    );
    const violation = await s.call("try_inputs", {
      file: "contract.pym",
      entry: "pay",
      inputs: { n: "0" },
    });
    assert.equal(violation.result.completion, "violated");
    assert.equal(violation.result.violation.code, "precondition");
    for (const method of ["verify", "simulate"]) {
      const run = await s.call("explore_behaviour", {
        file: "counter.pym",
        entry: "Counter",
        method,
        ...(method === "verify"
          ? {
              cover: "add",
              buffers: {
                "counter.pym": good.replace("invariant bounded = n <= 2;", ""),
              },
            }
          : {}),
        maxSteps: 4,
        maxSamples: 10,
        seed: "42",
      });
      assert.equal(run.results.exhaustive, method === "verify");
      if (method === "simulate") assert.match(run.meaning, /not exhaustive/);
      const properties = await s.call("read_run", {
        runId: run.runId,
        section: "properties",
      });
      const evidence = properties.items.filter(
        (p) => p.analysisKind === "behaviour",
      );
      assert.ok(evidence.length);
      const index = await s.call("read_run", {
        runId: run.runId,
        section: "property_index",
      });
      const domain = index.items.find((p) =>
        p.propertyId.endsWith("/state-domains"),
      );
      assert.deepEqual(
        [domain.eventCoverageCount, domain.neverEnabledCount],
        method === "verify" ? [2, 1] : [undefined, undefined],
      );
      if (method === "verify") {
        assert.equal(run.exitStatus, 0);
        assert.deepEqual(run.requiredEvent, {
          name: "add",
          status: "reached",
          shortestPathLength: 1,
        });
        const path = await s.call("read_run", {
          runId: run.runId,
          section: "event_path",
        });
        assert.deepEqual(
          path.items.map(({ operation, span }) => [
            operation,
            span.file,
            span.line,
          ]),
          [["add", "counter.pym", 1]],
        );
      } else {
        const sampled = await s.call("read_run", {
          runId: run.runId,
          section: "sampled_events",
        });
        assert.equal(domain.sampledEventCount, 2);
        assert.deepEqual(
          sampled.items.map(({ event }) => [
            event.name,
            event.span.file,
            event.transitionsTaken,
          ]),
          [
            ["add", "counter.pym", 20],
            ["reset", "counter.pym", 0],
          ],
        );
      }
      const sections =
        method === "verify"
          ? ["event_path", "event_coverage"]
          : ["sampled_events"];
      for (const section of sections) {
        const query = { runId: run.runId, section };
        const found = await s.call("read_run", { ...query, eventName: "add" });
        assert.deepEqual(
          found.items.map((item) => [
            item.index,
            (item.event ?? item).span.line,
          ]),
          [[0, 1]],
        );
        const absent = await s.call("read_run", { ...query, eventName: "ad" });
        assert.deepEqual(
          [absent.total, absent.items, absent.nextOffset],
          [section === "event_path" ? 1 : 2, [], null],
        );
        if (section !== "event_path") {
          const missed = await s.call("read_run", {
            ...query,
            zeroTransitionsOnly: true,
          });
          assert.deepEqual(
            missed.items.map(({ index, event }) => [index, event.name]),
            [[1, "reset"]],
          );
        }
      }
      const events = await s.call("read_run", {
        runId: run.runId,
        section: "event_coverage",
      });
      assert.deepEqual(
        events.items.map(({ event }) => [
          event.name,
          event.span.file,
          event.enabledStates,
          event.transitionsTaken,
        ]),
        method === "verify"
          ? [
              ["add", "counter.pym", 2, 2],
              ["reset", "counter.pym", 0, 0],
            ]
          : [],
      );
      assert.ok(evidence.every((p) => p.exhaustive === (method === "verify")));
      assert.ok(
        evidence.every(
          (p) =>
            p.completion === "complete" && p.outcome === "no_counterexample",
        ),
        JSON.stringify(properties),
      );
      assert.ok(
        evidence.every(
          (p) =>
            p.method ===
            (method === "verify" ? "finite_model_check" : "simulation"),
        ),
      );
    }
    if (process.env.R1C_EVIDENCE)
      await writeFile(
        join(process.env.R1C_EVIDENCE, "design-loop.json"),
        JSON.stringify(s.log, null, 2) + "\n",
      );
  } finally {
    await s?.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("every documented MCP call executes as written, including explicit legacy refusals", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-r1c-docs-"));
  let s;
  try {
    await initializeWorkspace(root, "Documented MCP examples");
    s = await connect(root);
    const markdown = await readFile("docs/mcp.md", "utf8");
    const blocks = [
      ...markdown.matchAll(/```js\n\/\/ verified-mcp\n([\s\S]*?)```/g),
    ].map((m) => m[1]);
    assert.ok(blocks.length > 0);
    const AsyncFunction = Object.getPrototypeOf(
      async function () {},
    ).constructor;
    const refuse = async (name, args) => {
      const r = await s.raw(name, args);
      assert.equal(r.result.isError, true, JSON.stringify(r));
      return r;
    };
    await new AsyncFunction(
      "call",
      "write",
      "expect",
      "refuse",
      blocks.join("\n"),
    )(
      s.call,
      async (file, text) => {
        await mkdir(dirname(join(root, file)), { recursive: true });
        await writeFile(join(root, file), text);
      },
      (condition) => assert.ok(condition),
      refuse,
    );
    {
      // An import source is inside the project once links are followed;
      // a refusal names no machine path. A bundle is bounded before parsing.
      const outside = await mkdtemp(join(tmpdir(), "pym-outside-"));
      try {
        await writeFile(join(outside, "secret.md"), "# Outside\n");
        await writeFile(join(outside, "design.json"), "{}");
        await symlink(outside, join(root, "linked"));
        await symlink(join(outside, "design.json"), join(root, "linked.json"));
        // Sparse: refused by its size before a byte is read.
        await writeFile(join(root, "huge.json"), "");
        await truncate(join(root, "huge.json"), 65 * 1024 * 1024);
        for (const source of ["..", outside, "linked", "linked.json"]) {
          const r = await refuse("design_documents", {
            action: "import",
            source,
            preview: true,
          });
          const text = JSON.stringify(r.result.content);
          assert.match(text, /outside the project/, source);
          // Only the path the agent gave is named, never a resolved one.
          if (source !== outside) assert.ok(!text.includes(tmpdir()), source);
        }
        const huge = await refuse("design_documents", {
          action: "import",
          source: "huge.json",
          preview: true,
        });
        assert.match(JSON.stringify(huge.result.content), /64 MiB/);
        // An export is created only inside the project: a linked parent
        // folder leading outside is refused and nothing is written there.
        const exported = await refuse("design_history", {
          action: "export",
          file: "linked/history.json",
        });
        assert.match(
          JSON.stringify(exported.result.content),
          /outside the project/,
        );
        assert.deepEqual((await readdir(outside)).sort(), [
          "design.json",
          "secret.md",
        ]);
        // A file system refusal names the project-relative file and a plain
        // cause, never the system's message with the machine path.
        await mkdir(join(root, "read-only"));
        await chmod(join(root, "read-only"), 0o555);
        const denied = JSON.stringify(
          (
            await refuse("design_history", {
              action: "export",
              file: "read-only/history.json",
            })
          ).result.content,
        );
        assert.ok(
          denied.includes("read-only/history.json: permission denied") &&
            !denied.includes(root),
          denied,
        );
        await chmod(join(root, "read-only"), 0o755);
        // One spelling per document path: another spelling of a file is
        // refused, never stored as a second document over the same file.
        for (const path of ["a//b.md", "./b.md", "a/./b.md", "a/", "/b.md"])
          assert.match(
            JSON.stringify(
              (
                await refuse("design_documents", {
                  action: "put",
                  path,
                  text: "x",
                  createOnly: true,
                })
              ).result.content,
            ),
            /relative document path, spelt one way/,
            path,
          );
      } finally {
        await rm(outside, { recursive: true, force: true });
      }
    }
    const tools = (await s.client.listTools()).tools.map((t) => t.name);
    const exercised = new Set(s.log.map((e) => e.name));
    assert.deepEqual(
      tools.filter((name) => !exercised.has(name)),
      [],
      "Every registered tool needs an executed documentation example",
    );
    if (process.env.R1C_EVIDENCE)
      await writeFile(
        join(process.env.R1C_EVIDENCE, "documented-calls.json"),
        JSON.stringify(
          s.log.map((e) => ({
            name: e.name,
            args: e.args,
            bytes: e.bytes,
            isError: e.isError,
          })),
          null,
          2,
        ) + "\n",
      );
  } finally {
    await s?.close();
    await rm(root, { recursive: true, force: true });
  }
});

// R1-J: the MCP resource pymtheg://code/guide (docs/code-guide.md) is a worked
// session. Every `// verified-mcp` block runs here, in order, over real stdio
// MCP, in a folder that was never initialised; every tool and action the guide
// names must exist in tools/list.

const guide = await readFile("docs/code-guide.md", "utf8");

const Ajv2020 = Ajv2020Module.default ?? Ajv2020Module;
// The formats defined by JSON Schema 2020-12 (Validation, section 7.3). Strict
// ajv without a format plugin rejects every format it does not know, standard
// or not; clients that validate formats load a plugin covering these. They are
// declared known (not checked), so only a non-standard format fails.
const standardFormats = Object.fromEntries(
  [
    "date-time",
    "date",
    "time",
    "duration",
    "email",
    "idn-email",
    "hostname",
    "idn-hostname",
    "ipv4",
    "ipv6",
    "uri",
    "uri-reference",
    "iri",
    "iri-reference",
    "uuid",
    "uri-template",
    "json-pointer",
    "relative-json-pointer",
    "regex",
  ].map((name) => [name, true]),
);

// MCP clients and gateways may compile tool schemas with a strict JSON Schema
// validator. Every schema the real server lists must compile under ajv's
// default (strict) settings: a non-standard keyword or format, such as zod's
// `format: "starts_with"`, fails here.
test("the code guide resource is served, every tool and action it names exists, every tool schema compiles with strict Ajv2020, and every example in it runs as written", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-r1j-guide-"));
  let s;
  try {
    execFileSync("git", ["init", "-q", root]);
    s = await connect(root);
    const { resources } = await s.client.listResources();
    assert.ok(resources.some((r) => r.uri === "pymtheg://code/guide"));
    const served = await s.client.readResource({
      uri: "pymtheg://code/guide",
    });
    assert.equal(served.contents[0].text, guide);
    {
      // Every tool and action the code guide names exists in tools/list.
      const { tools } = await s.client.listTools();
      const byName = new Map(tools.map((t) => [t.name, t]));
      const called = [...guide.matchAll(/call\("([a-z_]+)"/g)].map((m) => m[1]);
      assert.ok(called.length > 10);
      for (const name of called) assert.ok(byName.has(name), name);
      const actions = (tool) =>
        byName.get(tool).inputSchema.properties.action.enum;
      for (const m of guide.matchAll(/action: "([a-z_]+)"/g))
        assert.ok(
          actions("code_graph").includes(m[1]) ||
            actions("requirement_links").includes(m[1]),
          m[1],
        );
      for (const m of guide.matchAll(/links_\("([a-z_]+)"/g))
        assert.ok(actions("requirement_links").includes(m[1]), m[1]);
      // The argument table lists exactly the requirement_links actions.
      const table = [...guide.matchAll(/^\| `([a-z_]+)` +\|/gm)].map(
        (m) => m[1],
      );
      assert.deepEqual(table.sort(), [...actions("requirement_links")].sort());
    }
    {
      // Every tool schema compiles with strict Ajv2020 (comment above).
      const { tools } = await s.client.listTools();
      assert.ok(tools.length > 0);
      const compiled = new Map();
      for (const tool of tools)
        for (const kind of ["inputSchema", "outputSchema"]) {
          const schema = tool[kind];
          if (schema === undefined) continue;
          let validate;
          assert.doesNotThrow(() => {
            validate = new Ajv2020({ formats: standardFormats }).compile(
              schema,
            );
          }, `${tool.name}.${kind}`);
          compiled.set(`${tool.name}.${kind}`, validate);
        }
      // The source-target rule still reaches clients, as a pattern.
      const read = compiled.get("read_architecture.inputSchema");
      assert.ok(read);
      assert.equal(read({ sourceTargets: ["source:a.ts#f"] }), true);
      assert.equal(read({ sourceTargets: ["a.ts#f"] }), false);
    }
    const blocks = [
      ...guide.matchAll(/```js\n\/\/ verified-mcp\n([\s\S]*?)```/g),
    ].map((m) => m[1]);
    assert.ok(blocks.length >= 7);
    const AsyncFunction = Object.getPrototypeOf(
      async function () {},
    ).constructor;
    await new AsyncFunction("call", "write", "expect", blocks.join("\n"))(
      s.call,
      async (file, text) => {
        await mkdir(dirname(join(root, file)), { recursive: true });
        await writeFile(join(root, file), text);
      },
      (condition) => assert.ok(condition),
    );
    if (process.env.R1J_GUIDE_LOG)
      await writeFile(
        process.env.R1J_GUIDE_LOG,
        JSON.stringify(s.log, null, 1) + "\n",
      );
    // The first planning write left for Git what pymtheg init leaves, plus
    // the design it wrote.
    const status = execFileSync(
      "git",
      ["-C", root, "status", "--porcelain", "-uall", ".pymtheg"],
      { encoding: "utf8" },
    )
      .trim()
      .split("\n")
      .sort();
    assert.deepEqual(
      status.filter(
        (line) =>
          !line.startsWith("?? .pymtheg/design/") ||
          /design\/\.git(attributes|ignore)$/.test(line),
      ),
      [
        "?? .pymtheg/.gitignore",
        "?? .pymtheg/design/.gitattributes",
        "?? .pymtheg/design/.gitignore",
        "?? .pymtheg/project.json",
        "?? .pymtheg/settings.json",
      ],
    );
    assert.ok(status.includes("?? .pymtheg/design/plan/records/R1.json"));
  } finally {
    await s?.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("MCP launched without a path recognizes an initialized empty project from its subfolder", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-mcp-init-"));
  let client;
  try {
    const initialized = await initializeWorkspace(root, "Shared project");
    const marker = await readFile(join(root, ".pymtheg/project.json"), "utf8");
    const child = join(root, "src");
    await mkdir(child);
    client = new Client({ name: "init-test", version: "1" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [resolve("dist/cli/main.js"), "mcp"],
        cwd: child,
        stderr: "pipe",
      }),
    );
    const info = await client.callTool({ name: "project_info", arguments: {} });
    assert.equal(info.isError, undefined);
    const project = info.structuredContent ?? JSON.parse(info.content[0].text);
    assert.equal(project.root, root);
    assert.equal(project.workspace.id, initialized.workspace.id);
    assert.equal(project.totalFiles, 0);
    const checked = await client.callTool({
      name: "check_design",
      arguments: {
        file: "design.pym",
        buffers: { "design.pym": "flow design() -> Unit {}" },
      },
    });
    assert.equal(checked.isError, undefined, JSON.stringify(checked));
    const result =
      checked.structuredContent ?? JSON.parse(checked.content[0].text);
    assert.equal(result.exitStatus, 0);
    assert.deepEqual((await readdir(root)).sort(), [".pymtheg", "src"]);
    // The check's run is kept with the project's local data. (Elsewhere than
    // on Linux a watch writes its marks beside the index, watch.ts.)
    assert.deepEqual((await readdir(join(root, ".pymtheg"))).sort(), [
      ".gitignore",
      "design",
      "project.json",
      ...(process.platform === "linux" ? [] : ["rebuildable"]),
      "settings.json",
      "shared",
    ]);
    assert.equal(
      await readFile(join(root, ".pymtheg/project.json"), "utf8"),
      marker,
    );
  } finally {
    await client?.close();
    await rm(root, { recursive: true, force: true });
  }
});
