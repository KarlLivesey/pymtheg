// node repro-docs.mjs BUILD_DIR WORK_DIR: MCP answers about documented
// declarations (Go, TypeScript, Rust) with one build of pymtheg.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
const [build, work] = process.argv.slice(2).map((p) => resolve(p));
// Run from a checkout's root (bare imports resolve from the script's folder).
const { Client } = await import("@modelcontextprotocol/client");
const { StdioClientTransport } = await import("@modelcontextprotocol/client/stdio");
rmSync(work, { recursive: true, force: true });
const files = {
  "go.mod": "module example.com/demo\n\ngo 1.22\n",
  "calc/calc.go": "package calc\n\n// Fast adds one.\n// It never fails.\nfunc Fast(x int) int { return x + 1 }\n",
  "web/app.ts": "/** Greets a person by name. */\nexport function greet(name: string): string {\n  return `hi ${name}`;\n}\n",
  "rs/Cargo.toml": '[package]\nname = "demo"\nversion = "0.1.0"\nedition = "2021"\n',
  "rs/src/lib.rs": "/// Doubles a number.\n#[inline]\npub fn double(x: u32) -> u32 {\n    x * 2\n}\n",
};
for (const [path, text] of Object.entries(files)) {
  mkdirSync(join(work, path, ".."), { recursive: true });
  writeFileSync(join(work, path), text);
}
const cli = join(build, "dist/cli/main.js");
execFileSync(process.execPath, [cli, "init", work, "--name", "demo", "--source-only"], { stdio: "ignore" });
const transport = new StdioClientTransport({ command: process.execPath, args: [cli, "mcp", work], env: { ...process.env }, stderr: "pipe" });
const client = new Client({ name: "repro", version: "1" });
await client.connect(transport);
const call = async (name, args) => {
  const r = await client.callTool({ name, arguments: args }, { timeout: 120000 });
  let body = r.structuredContent;
  if (!body) try { body = JSON.parse(r.content[0].text); } catch { body = { error: r.content[0].text.slice(0, 120) }; }
  if (r.isError) return { error: body };
  return body.state === "running" && body.jobId ? (await call("graph_result", { jobId: body.jobId, wait: true })) : body;
};
await call("code_graph", { action: "index" });
const out = {};
for (const name of ["Fast", "greet", "double"]) {
  const symbol = await call("code_graph", { action: "symbol", query: name, section: "symbols" });
  const row = (symbol.items ?? []).find((r) => r.name === name);
  const explore = await call("code_graph", { action: "explore", query: name });
  const text = explore.explore?.text ?? "";
  out[name] = { doc: row?.doc ?? null, exploreSource: text.split("\n").filter((l) => /^\d+ {2}/.test(l)).slice(0, 3) };
}
out.detailSection = (await call("code_graph", { action: "symbol", query: "Fast", section: "detail" })).error ? "rejected" : "accepted";
await call("plan_versions", { action: "start", id: "v1", title: "First", items: [{ item: "R1", title: "Add one", note: "Adds one so counts start at 1.", kind: "function" }] }).catch(() => null);
await call("requirement_links", { action: "add", record: "R1", selector: "Fast" });
const item = await call("plan_versions", { action: "item", item: "R1" });
out.planItem = { note: item.note ?? item.item?.note ?? null, code: (item.code ?? item.item?.code ?? []).map((c) => ({ identity: c.identity, doc: c.doc ?? null })) };
console.log(JSON.stringify(out, null, 1));
await client.close();
