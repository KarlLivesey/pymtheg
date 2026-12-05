// Minimal MCP stdio client, as an agent would use the server:
//   node mcpask.mjs PYMTHEG_BIN PROJECT_DIR questions.json PIN [tools]
// questions.json maps a pin name to [{ q, tool, args }]. Prints, per question,
// how many calls it took, the reply size and the first SHOW characters.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const [bin, project, questionsFile, pin, mode] = process.argv.slice(2);
const questions = JSON.parse(readFileSync(questionsFile, "utf8"))[pin];
const child = spawn(bin, ["mcp", project], { stdio: ["pipe", "pipe", "inherit"] });
const pending = new Map();
let nextId = 1;
createInterface({ input: child.stdout }).on("line", (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id !== undefined && pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
  }
});
const rpc = (method, params) =>
  new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
const notify = (method, params) =>
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");

await rpc("initialize", {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "usage-audit", version: "0" },
});
notify("notifications/initialized", {});
if (mode === "tools") {
  const tools = await rpc("tools/list", {});
  for (const t of tools.result.tools)
    console.log(`## ${t.name}\n${t.description}\n${JSON.stringify(t.inputSchema).slice(0, 1500)}\n`);
  const init = await rpc("resources/list", {});
  console.log(JSON.stringify(init.result ?? init.error).slice(0, 2000));
}
for (const { q, tool, args } of questions) {
  let calls = 1;
  const t0 = process.hrtime.bigint();
  let res = await rpc("tools/call", { name: tool, arguments: args });
  let sc = res.result?.structuredContent;
  while (sc?.state === "running") {
    calls++;
    res = await rpc("tools/call", { name: "graph_result", arguments: { jobId: sc.jobId, wait: true } });
    sc = res.result?.structuredContent;
  }
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const text = (res.result?.content ?? []).map((c) => c.text ?? "").join("\n") || JSON.stringify(res.error);
  console.log(`\n=== Q: ${q}\n--- ${tool} ${JSON.stringify(args)}  [calls ${calls}, ${text.length} chars text, ${JSON.stringify(sc ?? {}).length} chars structured, ${ms.toFixed(0)} ms]`);
  console.log(text.slice(0, Number(process.env.SHOW ?? 3000)));
}
child.stdin.end();
child.kill();
process.exit(0);
