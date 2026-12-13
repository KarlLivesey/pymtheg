// SPDX-License-Identifier: MIT
// The MCP server steps and the stdio client they drive it with.

import { spawn } from "node:child_process";
import type { ChildProcessByStdio } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import {
  BROKEN_CODE,
  BROKEN_MESSAGE,
  PROJECT,
  UNLINKED_PUBLIC,
  baseEnv,
} from "./driver-env.ts";
import { exit, same } from "./driver-expect.ts";
import { killGroup } from "./driver-process.ts";
import { excerpt, parseJson, step } from "./driver-record.ts";
import type { Json, Pym, StepDef, StepResult } from "./driver-record.ts";

/** An expectation on a step's parsed output. */
type JsonCheck = (j: Json) => string | null | undefined;

// ---------------------------------------------------------------- MCP client

class Mcp {
  declare child: ChildProcessByStdio<Writable, Readable, Readable>;
  declare stdout: string;
  declare stderr: string;
  declare pending: Map<number, (msg: Json) => void>;
  declare nextId: number;
  declare exited: Promise<number | null>;
  constructor(cmd: string[], cwd: string) {
    this.child = spawn(cmd[0]!, cmd.slice(1), {
      cwd,
      env: baseEnv,
      stdio: ["pipe", "pipe", "pipe"],
      detached: true,
    });
    this.stdout = "";
    this.stderr = "";
    this.pending = new Map();
    this.nextId = 1;
    this.exited = new Promise<number | null>((resolve) =>
      this.child.on("close", (code) => resolve(code)),
    );
    this.child.on("error", (e) => (this.stderr += String(e)));
    let buffer = "";
    this.child.stdout.on("data", (d) => {
      this.stdout += d;
      buffer += d;
      let i;
      while ((i = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, i).trim();
        buffer = buffer.slice(i + 1);
        if (!line) continue;
        let msg: Json;
        try {
          msg = JSON.parse(line);
        } catch {
          this.stderr += `[non-JSON on stdout] ${line}\n`;
          continue;
        }
        if (msg.id !== undefined && this.pending.has(msg.id)) {
          this.pending.get(msg.id)!(msg);
          this.pending.delete(msg.id);
        }
      }
    });
    this.child.stderr.on("data", (d) => (this.stderr += d));
  }
  request(method: string, params: unknown, timeoutMs = 300_000) {
    const id = this.nextId++;
    this.child.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n",
    );
    return new Promise<Json>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({
          error: { message: `no response to ${method} (safety stop)` },
        });
      }, timeoutMs);
      this.pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      void this.exited.then(() => {
        clearTimeout(timer);
        resolve({
          error: { message: `server exited before answering ${method}` },
        });
      });
    });
  }
  notify(method: string, params: unknown) {
    this.child.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n",
    );
  }
  take() {
    const out = { stdout: this.stdout, stderr: this.stderr };
    this.stdout = "";
    this.stderr = "";
    return out;
  }
  async close() {
    this.child.stdin.end();
    const timer = setTimeout(() => killGroup(this.child, "SIGKILL"), 30_000);
    const code = await this.exited;
    clearTimeout(timer);
    return code;
  }
}

/** The JSON content of a tools/call answer: structuredContent, else the first text block parsed. */
function toolContent(response: Json): Json {
  const result = response?.result;
  if (!result) return null;
  if (result.structuredContent) return result.structuredContent;
  const text = result.content?.find((c: Json) => c.type === "text")?.text;
  return text ? parseJson(text) : null;
}
/** Decoded text blocks of every tools/call answer in a value, so stack traces inside JSON strings are seen. */
function decodedTexts(value: unknown) {
  const out: string[] = [];
  const walk = (v: Json) => {
    if (!v || typeof v !== "object") return;
    if (Array.isArray(v.content))
      for (const c of v.content)
        if (c?.type === "text" && typeof c.text === "string") out.push(c.text);
    for (const x of Object.values(v)) walk(x);
  };
  walk(value);
  return out.join("\n");
}

export async function mcpSteps(pym: Pym) {
  const mcp = new Mcp(pym(["mcp", PROJECT]), PROJECT);
  let tools: string[] | null = null; // null until tools/list succeeds
  const called = new Set<string>();
  const ctx: Record<string, Json> = {};
  // Each MCP step: needs a successful tools/list and the tool(s) it uses listed.
  const call = (
    id: string,
    display: string,
    uses: string[],
    fn: () => Promise<Json>,
    def: Partial<StepDef> = {},
  ) =>
    step({
      id,
      display,
      ...def,
      run: async () => {
        if (tools === null)
          return {
            exitCode: null,
            ...mcp.take(),
            json: { unavailable: "tools/list did not succeed" },
          };
        const missing = uses.filter((u) => !tools!.includes(u));
        if (missing.length)
          return {
            exitCode: null,
            ...mcp.take(),
            json: { unavailable: `not in tools/list: ${missing.join(", ")}` },
          };
        for (const u of uses) called.add(u);
        const value = await fn();
        return {
          ...mcp.take(),
          exitCode: null,
          json: value,
          extraText: decodedTexts(value),
        };
      },
      expect: (r) =>
        r.json?.unavailable
          ? r.json.unavailable
          : def.expect
            ? def.expect(r)
            : null,
    });
  const rpc = (response: Json) =>
    response?.error
      ? `JSON-RPC error: ${response.error.message}`
      : !response?.result
        ? "no result"
        : response.result.isError
          ? `tool returned isError: ${excerpt(decodedTexts({ r: response.result }), 200)}`
          : null;
  const tool = async (name: string, args: unknown): Promise<Json> => {
    const response = await mcp.request("tools/call", { name, arguments: args });
    const problem = rpc(response);
    if (problem)
      throw Object.assign(Error(`${name}: ${problem}`), { response });
    return toolContent(response);
  };
  // A thrown tool error is the step's expectation failure, not a harness error.
  const guarded = (fn: () => Promise<Json>) => async (): Promise<Json> => {
    try {
      return await fn();
    } catch (e) {
      if ((e as { response?: Json }).response)
        return {
          toolError: (e as Error).message,
          response: (e as { response: Json }).response,
        };
      throw e;
    }
  };
  const ok = (check: JsonCheck) => (r: StepResult) =>
    r.json?.toolError ? r.json.toolError : check(r.json);

  await step({
    id: "mcp-initialize",
    display: "pymtheg mcp PROJECT (stdio) → initialize",
    run: async () => {
      const response = await mcp.request("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "pymtheg-acceptance", version: "1" },
      });
      mcp.notify("notifications/initialized", {});
      return { exitCode: null, ...mcp.take(), json: response };
    },
    expect: (r) =>
      r.json?.error
        ? `JSON-RPC error: ${r.json.error.message}`
        : r.json?.result?.serverInfo?.name
          ? null
          : "no serverInfo in initialize result",
  });
  await step({
    id: "mcp-tools-list",
    display: "tools/list (descriptions included in the output checks)",
    run: async () => {
      const response = await mcp.request("tools/list", {});
      if (!response.error && Array.isArray(response.result?.tools))
        tools = response.result.tools.map((t: Json) => t.name);
      return { exitCode: null, ...mcp.take(), json: response };
    },
    expect: (r) =>
      r.json?.error
        ? `JSON-RPC error: ${r.json.error.message}`
        : tools === null
          ? "tools/list returned no tool array"
          : tools.length
            ? null
            : "tools/list is empty",
    note: () => `${tools!.length} tools: ${tools!.join(", ")}`,
  });

  // Start with project_info, as the server's instructions say.
  await call(
    "mcp-project_info",
    "project_info {}",
    ["project_info"],
    guarded(() => tool("project_info", {})),
    {
      expect: ok((j) =>
        same(j.totalFiles, 3, "project_info.totalFiles (.pym designs)"),
      ),
    },
  );
  await call(
    "mcp-design_recipe",
    'design_recipe {action:"list"}',
    ["design_recipe"],
    guarded(() => tool("design_recipe", { action: "list" })),
    {
      expect: ok((j) =>
        j.recipes?.some((x: Json) => x.id === "decision")
          ? null
          : `recipes: ${JSON.stringify(j.recipes?.map((x: Json) => x.id))}`,
      ),
    },
  );
  await call(
    "mcp-read_source",
    'read_source {file:"designs/order.pym", startLine:2, limit:1}',
    ["read_source"],
    guarded(() =>
      tool("read_source", {
        file: "designs/order.pym",
        startLine: 2,
        limit: 1,
      }),
    ),
    {
      expect: ok((j) =>
        same(j.lines, ["machine Order {"], "line 2 of designs/order.pym"),
      ),
    },
  );
  await call(
    "mcp-check_design",
    'check_design {file:"designs/order.pym"}',
    ["check_design"],
    guarded(() => tool("check_design", { file: "designs/order.pym" })),
    {
      expect: ok((s) =>
        same(
          {
            exitStatus: s.exitStatus,
            errors: s.findings?.errors,
            warnings: s.findings?.warnings,
          },
          { exitStatus: 0, errors: 0, warnings: 0 },
          "valid design verdict",
        ),
      ),
    },
  );
  await call(
    "mcp-check_design-broken",
    'check_design {file:"designs/broken.pym"}, then read_run {section:"findings"}',
    ["check_design", "read_run"],
    guarded(async () => {
      const summary = await tool("check_design", {
        file: "designs/broken.pym",
      });
      const findings = await tool("read_run", {
        runId: summary.runId,
        section: "findings",
      });
      return { summary, findings };
    }),
    {
      // The complete diagnostic on ONE finding: code, exact message, file, line, column; and nothing else.
      expect: ok(({ summary, findings }) => {
        if (summary.exitStatus !== 1)
          return `exitStatus ${summary.exitStatus}, expected 1`;
        const items = findings.items ?? [];
        const got = items.map((i: Json) => ({
          code: i.code,
          message: i.message,
          file: i.location?.file,
          line: i.location?.line,
          column: i.location?.column,
          severity: i.severity,
        }));
        return same(
          got,
          [
            {
              code: BROKEN_CODE,
              message: BROKEN_MESSAGE,
              file: "designs/broken.pym",
              line: 7,
              column: 27,
              severity: "error",
            },
          ],
          "broken-design findings",
        );
      }),
    },
  );
  for (const method of ["verify", "simulate"])
    await call(
      `mcp-explore_behaviour-${method}`,
      `explore_behaviour {entry:"Order", method:"${method}"}, then read_run {section:"properties"}`,
      ["explore_behaviour", "read_run"],
      guarded(async () => {
        const s = await tool("explore_behaviour", {
          file: "designs/order.pym",
          entry: "Order",
          method,
          maxSteps: 6,
          maxSamples: 200,
        });
        const properties = await tool("read_run", {
          runId: s.runId,
          section: "properties",
        });
        return { s, properties };
      }),
      {
        expect: ok(({ s, properties }) => {
          const behaviour = (properties.items ?? []).filter(
            (p: Json) =>
              p.analysisKind === "behaviour" ||
              p.method === "finite_model_check" ||
              p.method === "simulation",
          );
          return (
            same(
              {
                exitStatus: s.exitStatus,
                exhaustive: s.results?.exhaustive,
                counterexamples: s.results?.counterexamples,
                unresolved: s.results?.unresolved,
              },
              {
                exitStatus: 0,
                exhaustive: method === "verify",
                counterexamples: 0,
                unresolved: 0,
              },
              `${method} summary`,
            ) ??
            same(
              [
                ...new Set(
                  behaviour.map(
                    (p: Json) =>
                      `${p.method}/${p.outcome}/${p.completion}/${p.exhaustive}`,
                  ),
                ),
              ],
              [
                `${method === "verify" ? "finite_model_check" : "simulation"}/no_counterexample/complete/${method === "verify"}`,
              ],
              `${method} properties`,
            )
          );
        }),
      },
    );
  const FLOW = "designs/next.pym";
  const flowBuffers = {
    [FLOW]: "flow next(n: Nat) -> Nat { return n + 1; }\n",
  };
  await call(
    "mcp-try_inputs",
    `try_inputs {file:"${FLOW}" (buffer only), entry:"next", inputs:{n:"41"}}`,
    ["try_inputs"],
    guarded(() =>
      tool("try_inputs", {
        file: FLOW,
        buffers: flowBuffers,
        entry: "next",
        inputs: { n: "41" },
      }),
    ),
    {
      expect: ok((j) =>
        same(
          [j.result?.completion, String(j.result?.output)],
          ["complete", "42"],
          "try_inputs result",
        ),
      ),
    },
  );
  await call(
    "mcp-evidence-pages",
    "Read the failed payment trace, empty list replay and large trial output as JSON pages",
    [
      "explore_behaviour",
      "check_design",
      "read_run",
      "try_inputs",
      "read_trace_step",
      "read_replay_example",
      "read_trial_result",
    ],
    guarded(async () => {
      const read = async (name: string, args: Record<string, unknown>) => {
        let text = "";
        for (;;) {
          const page = await tool(name, { ...args, offset: text.length });
          text += page.text;
          if (page.nextOffset === null) return parseJson(text);
          if (!page.text || page.nextOffset !== text.length) return null;
        }
      };
      const properties = async (runId: string) =>
        (await tool("read_run", { runId, section: "property_index" })).items;
      const failed = await tool("explore_behaviour", {
        file: "designs/overcharge.pym",
        entry: "Overcharge",
        method: "verify",
      });
      const violation = (await properties(failed.runId)).find(
        (p: Json) => p.trace,
      );
      const last = await read("read_trace_step", {
        runId: failed.runId,
        propertyId: violation?.propertyId,
        step: violation?.trace.total - 1,
      });
      const checked = await tool("check_design", {
        file: FLOW,
        buffers: {
          [FLOW]: "flow first(xs: List<Nat>) -> Nat { return xs[0]; }",
        },
      });
      const replay = (await properties(checked.runId)).find(
        (p: Json) => p.replayExampleCount,
      );
      const example = await read("read_replay_example", {
        runId: checked.runId,
        propertyId: replay?.propertyId,
        index: 0,
      });
      const value = "x".repeat(256 * 1024);
      const trial = await tool("try_inputs", {
        file: FLOW,
        buffers: { [FLOW]: "flow echo(s: String) -> String { return s; }" },
        entry: "echo",
        inputs: { s: value },
      });
      const reply = await read("read_trial_result", { trialId: trial.trialId });
      return [
        last?.values?.charges,
        example?.inputs?.xs,
        reply?.result?.output === value,
      ];
    }),
    {
      expect: ok((j) =>
        same(j, ["2", [], true], "trace, replay and trial pages"),
      ),
    },
  );
  await call(
    "mcp-design_interface",
    'check_design (flow buffer), then design_interface {action:"symbols", query:"next"}',
    ["check_design", "design_interface"],
    guarded(async () => {
      const checked = await tool("check_design", {
        file: FLOW,
        buffers: flowBuffers,
      });
      ctx.flowRun = checked.runId;
      const symbols = await tool("design_interface", {
        action: "symbols",
        runId: checked.runId,
        query: "next",
      });
      return { checked, symbols };
    }),
    {
      expect: ok(({ checked, symbols }) =>
        checked.exitStatus !== 0
          ? `flow check exitStatus ${checked.exitStatus}`
          : symbols.symbols?.some((x: Json) => x.name === "next")
            ? null
            : `symbols: ${JSON.stringify(symbols.symbols?.map((x: Json) => x.name))}`,
      ),
    },
  );
  await call(
    "mcp-emit_scaffold",
    'emit_scaffold {target:"typescript"}',
    ["emit_scaffold"],
    guarded(
      async () =>
        (ctx.scaffold = await tool("emit_scaffold", {
          runId: ctx.flowRun,
          target: "typescript",
        })),
    ),
    {
      expect: ok((j) =>
        typeof j.source === "string" &&
        /function next\(/.test(j.source) &&
        j.emissionId
          ? null
          : `scaffold: ${excerpt(JSON.stringify(j), 160)}`,
      ),
    },
  );
  // One page holding the whole source: it must equal what emit_scaffold returned.
  await call(
    "mcp-read_scaffold",
    'read_scaffold {section:"source", offset:0, limit:4096}',
    ["read_scaffold"],
    guarded(() =>
      tool("read_scaffold", {
        emissionId: ctx.scaffold?.emissionId,
        section: "source",
        offset: 0,
        limit: 4096,
      }),
    ),
    {
      expect: ok((j) =>
        typeof j.text !== "string" ||
        !/^[0-9a-f]{64}$/.test(j.contentHash ?? "")
          ? `page: ${excerpt(JSON.stringify(j), 200)}`
          : same(
              [
                j.text === ctx.scaffold?.source,
                j.nextOffset ?? null,
                j.totalCharacters,
              ],
              [true, null, ctx.scaffold?.source?.length],
              "scaffold page (equals emitted source, complete)",
            ),
      ),
    },
  );
  await call(
    "mcp-emit_implementation_check",
    'emit_implementation_check {target:"go", implementationType:"*Worker"}',
    ["emit_implementation_check"],
    guarded(() =>
      tool("emit_implementation_check", {
        runId: ctx.flowRun,
        target: "go",
        implementationType: "*Worker",
      }),
    ),
    {
      expect: ok((j) =>
        typeof j.source === "string" && j.source.includes("PymthegContracts")
          ? null
          : `source: ${excerpt(String(j.source), 160)}`,
      ),
    },
  );

  // Code graph over MCP (R1-C): index, search and exact callers in all three languages.
  // Each result wait is bounded (about 45 s): follow a running job to its end.
  const settle = async (
    name: string,
    reply: Json,
    extra = {},
  ): Promise<Json> => {
    while (reply.state === "running")
      reply = await tool(name, { jobId: reply.jobId, wait: true, ...extra });
    return reply;
  };
  const graph = async (args: Record<string, unknown>): Promise<Json> =>
    settle("graph_result", await tool("code_graph", args));
  await call(
    "mcp-code_graph-index",
    'code_graph {action:"index"}',
    ["code_graph", "graph_result"],
    guarded(() => graph({ action: "index" })),
    {
      expect: ok((j) =>
        same(
          [j.state, j.summary?.status, j.summary?.failedFileCount],
          ["complete", "ok", 0],
          "index job",
        ),
      ),
    },
  );
  await call(
    "mcp-code_graph-search",
    'code_graph {action:"search", query:"Total"} (+ symbols page)',
    ["code_graph", "graph_result"],
    guarded(async () => {
      const answer = await graph({ action: "search", query: "Total" });
      const symbols = await tool("graph_result", {
        jobId: answer.jobId,
        section: "symbols",
      });
      return { answer, symbols };
    }),
    {
      expect: ok(({ answer, symbols }) => {
        const names = new Map(
          (symbols.items ?? []).map((s: Json) => [
            s.ref,
            `${s.name}@${s.file}`,
          ]),
        );
        const got = (answer.items ?? [])
          .filter((i: Json) => i.type === "match")
          .map(
            (i: Json) =>
              names.get(i.ref) ?? `${i.name ?? "?"}@${i.file ?? "?"}`,
          )
          .sort();
        return answer.state !== "complete"
          ? `state ${answer.state}`
          : same(
              got,
              [
                "ComputeTotal@service/pricing/total.go",
                "formatTotal@web/src/format.ts",
                "total.go@service/pricing/total.go",
              ],
              "search matches",
            );
      }),
    },
  );
  const mcpCallers = (
    id: string,
    symbol: string,
    expected: [string, string][],
  ) =>
    call(
      id,
      `code_graph {action:"callers", query:"${symbol}", section:"links"} (+ symbols page)`,
      ["code_graph", "graph_result"],
      guarded(async () => {
        const links = await graph({
          action: "callers",
          query: symbol,
          section: "links",
        });
        const symbols = await tool("graph_result", {
          jobId: links.jobId,
          section: "symbols",
        });
        return { links, symbols };
      }),
      {
        expect: ok(({ links, symbols }) => {
          const byRef = new Map<Json, Json>(
            (symbols.items ?? []).map((s: Json): [Json, Json] => [s.ref, s]),
          );
          const got = (links.items ?? [])
            .map(
              (l: Json) =>
                `${byRef.get(l.source)?.name}@${byRef.get(l.source)?.file}->${byRef.get(l.target)?.name}:${l.certainty}`,
            )
            .sort();
          return same(
            got,
            expected
              .map(([name, file]) => `${name}@${file}->${symbol}:definite`)
              .sort(),
            `MCP callers of ${symbol}`,
          );
        }),
      },
    );
  await mcpCallers("mcp-code_graph-callers-ts", "formatTotal", [
    ["renderBasket", "web/src/main.ts"],
  ]);
  await mcpCallers("mcp-code_graph-callers-go", "ComputeTotal", [
    ["main", "service/main.go"],
  ]);
  await mcpCallers("mcp-code_graph-callers-rust", "apply_discount", [
    ["main", "engine/src/main.rs"],
  ]);

  // Requirement links over MCP only (R1-C2): plan:R1 linked to a Go (by a
  // code_graph symbol reference), a Rust and a TypeScript symbol; check, edit,
  // refresh, undo; requirements_for; unlinked; one link_result handle followed.
  const links = async (
    action: string,
    args: Record<string, Json> = {},
  ): Promise<Json> => {
    const first = await tool("requirement_links", { action, ...args });
    return settle("link_result", first, { section: args.section ?? "items" });
  };
  const linkIds: Record<string, Json> = {};
  const MONEY = join(PROJECT, "web/src/money.ts");
  const moneyOriginal = readFileSync(MONEY, "utf8");
  const row = (l: Json) => `${l.record}/${l.symbol?.name}:${l.state}`;
  // All six links: plan:R2's three from the CLI steps and plan:R1's three from MCP.
  const allLinks = (r1: Record<string, string> = {}) =>
    [
      "plan:R1/percent_of",
      "plan:R1/roundCents",
      "plan:R1/taxFor",
      "plan:R2/ComputeTotal",
      "plan:R2/apply_discount",
      "plan:R2/formatTotal",
    ]
      .map((k) => `${k}:${r1[k] ?? "ok"}`)
      .sort();
  const linkCall = (
    id: string,
    display: string,
    fn: () => Promise<Json>,
    expect: JsonCheck,
  ) =>
    call(id, display, ["requirement_links", "link_result"], guarded(fn), {
      expect: ok(expect),
    });
  await linkCall(
    "mcp-requirement_links-requirement",
    'requirement_links {action:"requirement", id:"R1"}',
    () =>
      links("requirement", {
        id: "R1",
        title: "An order is charged at most once",
      }),
    (j) =>
      same(
        [j.summary?.status, j.items?.map((i: Json) => i.id)],
        ["created", ["plan:R1"]],
        "requirement",
      ),
  );
  await linkCall(
    "mcp-requirement_links-add-go",
    'code_graph {action:"symbol", query:"taxFor"}, then requirement_links {action:"add", record:"R1", selector:<symbol ref>}',
    async () => {
      const found = await graph({ action: "symbol", query: "taxFor" });
      const ref = found.items?.[0]?.ref;
      const added = await links("add", { record: "R1", selector: ref });
      linkIds.taxFor = added.items?.[0]?.id;
      return { ref, added };
    },
    ({ ref, added }) =>
      !/^symbol:[0-9a-f]{64}$/.test(ref ?? "")
        ? `code_graph symbol ref ${JSON.stringify(ref)}`
        : same(
            [
              added.summary?.status,
              added.items?.length,
              added.items?.[0]?.record,
              added.items?.[0]?.symbol?.name,
              added.items?.[0]?.symbol?.ref,
              typeof added.items?.[0]?.id,
            ],
            ["created", 1, "plan:R1", "taxFor", ref, "string"],
            "link to taxFor",
          ),
  );
  for (const [lang, symbol, path] of [
    ["rust", "percent_of", "engine/src/discount.rs"],
    ["ts", "roundCents", "web/src/money.ts"],
  ] as [string, string, string][])
    await linkCall(
      `mcp-requirement_links-add-${lang}`,
      `requirement_links {action:"add", record:"R1", selector:"${symbol}"}`,
      async () => {
        const added = await links("add", { record: "R1", selector: symbol });
        linkIds[symbol] = added.items?.[0]?.id;
        return added;
      },
      (j) =>
        same(
          [
            j.summary?.status,
            j.items?.length,
            j.items?.[0]?.record,
            j.items?.[0]?.symbol?.name,
            j.items?.[0]?.symbol?.path,
            typeof j.items?.[0]?.id,
          ],
          ["created", 1, "plan:R1", symbol, path, "string"],
          `link to ${symbol}`,
        ),
    );
  await linkCall(
    "mcp-requirement_links-list",
    'requirement_links {action:"list", record:"R1"}',
    () => links("list", { record: "R1" }),
    (j) =>
      same(
        (j.items ?? []).map(row).sort(),
        ["plan:R1/percent_of:ok", "plan:R1/roundCents:ok", "plan:R1/taxFor:ok"],
        "links of plan:R1",
      ),
  );
  const checkLinks = (
    id: string,
    expectedRows: string[],
    passed: boolean,
    extra: JsonCheck = () => null,
  ) =>
    linkCall(
      id,
      'requirement_links {action:"check"}',
      () => links("check"),
      (j) =>
        same(
          [(j.items ?? []).map(row).sort(), j.summary?.passed],
          [expectedRows, passed],
          "check",
        ) ?? extra(j),
    );
  await checkLinks("mcp-requirement_links-check", allLinks(), true);
  writeFileSync(
    MONEY,
    moneyOriginal.replace(
      "Math.round(value * 100) / 100",
      "Math.round(value * 100) / 100 + 0",
    ),
  );
  await checkLinks(
    "mcp-requirement_links-check-after-edit",
    allLinks({ "plan:R1/roundCents": "changed" }),
    false,
    (j) =>
      same(
        (j.items ?? [])
          .filter((l: Json) => l.state !== "ok")
          .map((l: Json) => [l.id, l.differs]),
        [[linkIds.roundCents, ["body"]]],
        "the changed link",
      ),
  );
  const refreshRound = (id: string) =>
    linkCall(
      id,
      'requirement_links {action:"refresh", link:<roundCents link>}',
      () => links("refresh", { link: linkIds.roundCents }),
      (j) =>
        same(
          [j.summary?.status, j.items?.[0]?.id],
          ["refreshed", linkIds.roundCents],
          "refresh",
        ),
    );
  await refreshRound("mcp-requirement_links-refresh");
  await checkLinks(
    "mcp-requirement_links-check-after-refresh",
    allLinks(),
    true,
  );
  writeFileSync(MONEY, moneyOriginal);
  await refreshRound("mcp-requirement_links-refresh-restored");
  await checkLinks("mcp-requirement_links-check-final", allLinks(), true);
  await linkCall(
    "mcp-requirement_links-requirements_for",
    'requirement_links {action:"requirements_for", symbol:"percent_of"}',
    () => links("requirements_for", { symbol: "percent_of" }),
    (j) =>
      same(
        (j.items ?? []).map(
          (t: Json) => `${t.record}:${t.via}:${t.symbol?.name}`,
        ),
        ["plan:R1:direct:percent_of"],
        "requirements for percent_of",
      ),
  );
  await linkCall(
    "mcp-requirement_links-unlinked",
    'requirement_links {action:"unlinked", symbols:true, section:"symbols"}',
    () => links("unlinked", { symbols: true, section: "symbols" }),
    (j) => {
      const names = (j.items ?? []).map((x: Json) => x.name);
      // The complete set, on one page: nothing more, nothing less.
      return (
        same(
          [j.nextOffset ?? null, j.total],
          [null, names.length],
          "unlinked page (complete)",
        ) ??
        same(
          names.map((n: Json, i: Json) => `${n}@${j.items[i].path}`).sort(),
          UNLINKED_PUBLIC,
          "unlinked public symbols",
        )
      );
    },
  );
  // A handle followed from running to finished.
  await linkCall(
    "mcp-link_result-handle",
    'requirement_links {action:"check", wait:false}, then link_result {jobId, wait:true}',
    async () => {
      const handle = await tool("requirement_links", {
        action: "check",
        wait: false,
      });
      const done = await settle("link_result", {
        state: "running",
        jobId: handle.jobId,
      });
      return { handle, done };
    },
    ({ handle, done }) =>
      same(
        [
          handle.state,
          typeof handle.jobId,
          done.state,
          done.jobId === handle.jobId,
          done.summary?.passed,
          (done.items ?? []).map(row).sort(),
        ],
        ["running", "string", "complete", true, true, allLinks()],
        "handle → result",
      ),
  );

  // Architecture: the requirement R1 created by `pymtheg link requirement` is
  // the plan record.
  await call(
    "mcp-read_architecture",
    'read_architecture {section:"summary"}',
    ["read_architecture"],
    guarded(() => tool("read_architecture", { section: "summary" })),
    {
      // `available:false` is reported only without a store; each requirement made one revision.
      expect: ok((j) =>
        same(
          [j.available, j.totalRevisions],
          [undefined, 2],
          "architecture summary (available; two revisions: plan:R2 by CLI, plan:R1 by MCP)",
        ),
      ),
    },
  );
  // Plan versions: plan:R1 (made over MCP, linked above) planned into v1.
  await call(
    "mcp-plan_versions",
    'plan_versions {action:"start", id:"v1", items:[{item:"R1"}]}, then plan_versions {}',
    ["plan_versions"],
    guarded(async () => {
      const started = await tool("plan_versions", {
        action: "start",
        id: "v1",
        title: "Acceptance",
        items: [{ item: "R1" }],
      });
      const status = await tool("plan_versions", {});
      return { started, status };
    }),
    {
      expect: ok(({ started, status }) =>
        same(
          [
            started.version?.id,
            status.version?.id,
            status.version?.progress?.total,
            (status.version?.items ?? []).map((i: Json) => i.item),
          ],
          ["v1", "v1", 1, ["R1"]],
          "plan version v1 with R1",
        ),
      ),
    },
  );
  // History archive over MCP: export everything, import it back (nothing new),
  // then remove the archive so the repository holds only design text.
  await call(
    "mcp-design_history",
    'design_history {action:"export", file}, then {action:"import", file}',
    ["design_history"],
    guarded(async () => {
      const file = "acceptance-history.json";
      try {
        const exported = await tool("design_history", {
          action: "export",
          file,
        });
        const imported = await tool("design_history", {
          action: "import",
          file,
        });
        return { exported, imported };
      } finally {
        rmSync(join(PROJECT, file), { force: true });
      }
    }),
    {
      expect: ok(({ exported, imported }) =>
        same(
          [
            exported.planVersions,
            exported.codeLinks >= 6,
            exported.checkpoints >= 1,
            imported.keptCurrent,
            imported.design?.planVersions,
            imported.design?.codeLinks,
          ],
          [1, true, true, true, 0, 0],
          "history export and re-import",
        ),
      ),
    },
  );
  // Design documents over MCP: add one, read it back, replace it at that revision.
  await call(
    "mcp-design_documents",
    'design_documents {action:"put", path, text}, read_architecture {section:"document"}, then put again with {revision}',
    ["design_documents", "read_architecture"],
    guarded(async () => {
      const path = "acceptance-overview.md";
      const put = await tool("design_documents", {
        action: "put",
        path,
        text: "# Overview\n\nOne service.\n",
      });
      const read = await tool("read_architecture", {
        section: "document",
        path,
      });
      const edited = await tool("design_documents", {
        action: "put",
        path,
        text: "# Overview\n\nTwo services.\n",
        revision: put.revision,
      });
      const after = await tool("read_architecture", {
        section: "document",
        path,
      });
      return { put, read, edited, after };
    }),
    {
      expect: ok(({ put, read, edited, after }) =>
        same(
          [
            read.revision === put.revision,
            read.text?.includes("One service"),
            typeof edited.revision,
            after.text?.includes("Two services"),
          ],
          [true, true, "string", true],
          "document put, read and replaced",
        ),
      ),
    },
  );
  // Every listed tool must have been exercised above; a new tool fails here
  // until the harness calls it.
  await step({
    id: "mcp-tool-coverage",
    display: "every tool in tools/list was called with a checked result",
    run: () => ({
      exitCode: null,
      json: { listed: tools, called: [...called] },
    }),
    expect: (r) => {
      if (r.json.listed === null) return "tools/list did not succeed";
      const unexercised = r.json.listed.filter((n: string) => !called.has(n));
      return unexercised.length
        ? `listed but not exercised by the harness: ${unexercised.join(", ")}`
        : null;
    },
    note: (r) => `${r.json.listed.length} tools listed, all called`,
  });
  await step({
    id: "mcp-shutdown",
    display: "close stdin; server exits 0",
    expect: exit(0),
    run: async () => ({ exitCode: await mcp.close(), ...mcp.take() }),
  });
}
