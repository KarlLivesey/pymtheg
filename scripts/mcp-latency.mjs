// SPDX-License-Identifier: MIT
// Times the MCP tools an agent uses in the loop against one project: a cold
// index, then each graph query repeated (first, median and max wall time).
// Timings are observations, not checks.
//   node scripts/mcp-latency.mjs <pymtheg-root> <project> [repeats]
// SYMBOL and FILE choose the query targets; NOSYNC=1 adds noSync.
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { join, resolve } from "node:path";

const root = resolve(process.argv[2] ?? ".");
const project = resolve(process.argv[3]);
const repeats = Number(process.argv[4] ?? 5);
const client = new Client({ name: "latency", version: "1" });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [join(root, "dist/cli/main.js"), "mcp", project],
  stderr: "inherit",
  env: { ...process.env },
});
const ms = () => Number(process.hrtime.bigint() / 1000000n);
const call = async (name, args) => {
  const start = ms();
  const r = await client.callTool(
    { name, arguments: args },
    {
      timeout: 3_600_000,
    },
  );
  return { ms: ms() - start, r };
};
const status = (r) => r.structuredContent?.state;
const brief = (r) =>
  JSON.stringify(r.structuredContent ?? r.content).slice(0, 300);

await client.connect(transport);
try {
  const info = await call("project_info", {});
  console.log("project_info first", info.ms, "ms");
  // Cold index: wait until the job finishes.
  const started = ms();
  let r = (
    await call("code_graph", {
      action: "index",
      trust: "source-only",
      download: { typescript: "no" },
    })
  ).r;
  const jobId = r.structuredContent?.jobId;
  while (["running", "queued"].includes(status(r)))
    r = (await call("graph_result", { jobId, wait: true })).r;
  console.log("index", ms() - started, "ms", brief(r));
  const symbol = process.env.SYMBOL ?? "createVitest";
  const file = process.env.FILE ?? "packages/vitest/src/node/create.ts";
  const extra = process.env.NOSYNC ? { noSync: true } : {};
  const steps = [
    ["project_info", {}],
    ["code_graph", { action: "status" }],
    ["code_graph", { action: "search", query: symbol }],
    ["code_graph", { action: "symbol", query: symbol }],
    ["code_graph", { action: "callers", query: symbol }],
    ["code_graph", { action: "callees", query: symbol }],
    ["code_graph", { action: "impact", query: symbol }],
    ["code_graph", { action: "file", query: file }],
    ["code_graph", { action: "explore", query: symbol }],
  ];
  const rows = [];
  for (const [name, base] of steps) {
    const args = name === "code_graph" ? { ...base, ...extra } : base;
    const times = [];
    let last;
    for (let i = 0; i < repeats; i++) {
      const t = await call(name, args);
      times.push(t.ms);
      last = t.r;
    }
    const sorted = [...times].sort((a, b) => a - b);
    rows.push({
      tool: name + (args.action ? ":" + args.action : ""),
      first: times[0],
      median: sorted[Math.floor(sorted.length / 2)],
      max: sorted.at(-1),
      error:
        status(last) === "error" || last.isError
          ? brief(last).slice(0, 120)
          : undefined,
      state: status(last),
    });
  }
  // A later page of the last answer.
  const lastJob = (
    await call("code_graph", { action: "explore", query: symbol })
  ).r.structuredContent?.jobId;
  const page = [];
  for (let i = 0; i < repeats; i++)
    page.push(
      (await call("graph_result", { jobId: lastJob, section: "symbols" })).ms,
    );
  page.sort((a, b) => a - b);
  rows.push({
    tool: "graph_result:symbols",
    first: page[0],
    median: page[Math.floor(page.length / 2)],
    max: page.at(-1),
  });
  rows.forEach((row) => (row.state = row.error ? "error" : "ok"));
  rows.sort((a, b) => b.median - a.median);
  console.table(rows);
} finally {
  await client.close();
}
