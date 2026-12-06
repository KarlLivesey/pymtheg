// SPDX-License-Identifier: MIT
// Auto-sync, end to end on a real pin: a `pymtheg mcp` server is connected
// over stdio while files are edited, added, deleted and renamed and git
// branches are switched. After each change the client polls `code_graph
// status` until the reply shows a newer revision with nothing pending
// (latency from save to visible), then the server's store is compared row
// for row with a cold index of the same tree (dump.mjs). Then idle CPU over
// a quiet minute, and resident memory through an edit loop.
//   node scripts/auto-sync/check.mjs <dist> <root> <work dir> <ts|go|rs> [soak minutes]
import "../isolated-home.mjs";
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { compareRows, storeRows } from "../reindex/dump.mjs";

const [distArg, rootArg, workArg, language, soakArg] = process.argv.slice(2);
if (!language)
  throw Error(
    "usage: check.mjs <dist> <root> <work dir> <ts|go|rs> [soak minutes]",
  );
const dist = resolve(distArg),
  root = resolve(rootArg),
  work = resolve(workArg);
mkdirSync(work, { recursive: true });
const here = new URL(".", import.meta.url).pathname;
const git = (...args) =>
  execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
const ext = { ts: ".ts", go: ".go", rs: ".rs" }[language];
const probe = (n) =>
  language === "ts"
    ? `\nexport function autoSyncProbe${n}(): number {\n  return ${n};\n}\n`
    : language === "go"
      ? `\nfunc AutoSyncProbe${n}() int {\n\treturn ${n}\n}\n`
      : `\npub fn auto_sync_probe_${n}() -> u32 {\n    ${n}\n}\n`;
/** A statement for the first function body in `text`, or undefined. */
const inBody = (text, n) => {
  const head = {
    ts: /\bfunction\b[^{;]*\{\n/,
    go: /\bfunc\b[^{]*\{\n/,
    rs: /\bfn\b[^{;]*\{\n/,
  }[language];
  const found = head.exec(text);
  if (!found) return undefined;
  const at = found.index + found[0].length;
  const line =
    language === "ts"
      ? `  void ${n};\n`
      : language === "go"
        ? `\t_ = ${n}\n`
        : `    let _auto_sync_probe = ${n};\n`;
  return text.slice(0, at) + line + text.slice(at);
};
/** A new file's text: a Go file names its folder's package. */
const fresh = (beside, n) =>
  language === "go"
    ? `${/^package \w+/m.exec(readFileSync(join(root, beside), "utf8"))[0]}\n${probe(n)}`
    : probe(n);
const sources = git("ls-files", `*${ext}`)
  .split("\n")
  .filter(
    (path) => path && !path.includes("test") && !path.includes("fixture"),
  );
if (sources.length < 10) throw Error(`too few ${ext} files`);

const client = new Client({ name: "auto-sync-check", version: "1" });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [join(dist, "cli/main.js"), "mcp", root],
  env: {
    ...process.env,
    PYMTHEG_AUTO_SYNC_TRACE: join(work, "syncs.jsonl"),
    PYMTHEG_GRAPH_DAEMON_LINGER_MS: "0",
  },
  stderr: "inherit",
});
await client.connect(transport);
const serverPid = transport.pid;
const call = async (name, args) => {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) throw Error(JSON.stringify(result.content).slice(0, 500));
  return result.structuredContent ?? JSON.parse(result.content[0].text);
};
const status = async () => {
  let reply = await call("code_graph", { action: "status", wait: true });
  while (reply.state === "running")
    reply = await call("graph_result", { jobId: reply.jobId, wait: true });
  return reply.summary.sync;
};
/** Polls until a revision newer than `after` shows with nothing pending. */
const synced = async (after) => {
  const started = performance.now();
  for (;;) {
    const sync = await status();
    if (
      sync.autoSync?.pending === false &&
      sync.revision !== undefined &&
      (after === undefined || sync.revision > after)
    )
      return {
        revision: sync.revision,
        ms: Math.round(performance.now() - started),
        sync,
      };
    if (performance.now() - started > 15 * 60_000)
      throw Error(`not synced: ${JSON.stringify(sync)}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};
const graphPath = join(root, ".pymtheg/rebuildable/graph.sqlite");
let coldRuns = 0;
const equal = () => {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const db = new DatabaseSync(graphPath, { readOnly: true });
  const projectId = db
    .prepare("SELECT value FROM graph_meta WHERE key='project'")
    .get()?.value;
  db.close();
  const cold = join(work, `cold-${coldRuns++}.sqlite`);
  execFileSync(
    process.execPath,
    [join(here, "../reindex/cold-once.mjs"), dist, root, cold, projectId],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  const differences = compareRows(storeRows(graphPath), storeRows(cold));
  for (const suffix of ["", "-wal", "-shm"])
    rmSync(cold + suffix, { force: true });
  return differences.map((d) => [d.table, d.onlyIncremental, d.onlyCold]);
};
const results = [];
const step = async (name, change) => {
  const before = (await status()).revision ?? 0;
  change();
  const { revision, ms } = await synced(before);
  const differences = equal();
  results.push({ name, ms, revision, equal: !differences.length, differences });
  console.log(
    `${name}: visible after ${ms} ms, revision ${revision}, ${differences.length ? "DIFFERENT " + JSON.stringify(differences) : "equal to cold"}`,
  );
};

// The first sync indexes the whole tree.
const first = await synced(undefined);
console.log(
  `initial sync: revision ${first.revision} after ${first.ms} ms, mode ${first.sync.autoSync?.mode}`,
);
const edited = sources
  .slice(Math.floor(sources.length / 3))
  .find((path) => inBody(readFileSync(join(root, path), "utf8"), 0));
const original = readFileSync(join(root, edited), "utf8");
await step("body edit", () =>
  writeFileSync(join(root, edited), inBody(original, 1)),
);
await step("body revert", () => writeFileSync(join(root, edited), original));
await step("add function", () => appendFileSync(join(root, edited), probe(1)));
await step("remove function", () =>
  writeFileSync(join(root, edited), original),
);
const added = join(
  sources[0].split("/").slice(0, -1).join("/") || ".",
  `auto_sync_probe${ext}`,
);
await step("add", () => writeFileSync(join(root, added), fresh(sources[0], 2)));
await step("rename", () =>
  renameSync(
    join(root, added),
    join(root, added.replace("probe", "probe_moved")),
  ),
);
await step("delete", () =>
  rmSync(join(root, added.replace("probe", "probe_moved"))),
);
// A branch that changes twenty files, removes two and adds one.
const base = git("rev-parse", "HEAD");
git("checkout", "-q", "-b", "auto-sync-check");
for (const path of sources.slice(1, 21))
  appendFileSync(join(root, path), probe(3));
for (const path of sources.slice(21, 23)) rmSync(join(root, path));
writeFileSync(
  join(
    root,
    sources[0].split("/").slice(0, -1).join("/") || ".",
    `auto_sync_branch${ext}`,
  ),
  fresh(sources[0], 4),
);
git("add", "-A");
git(
  "-c",
  "user.name=check",
  "-c",
  "user.email=check@example.invalid",
  "commit",
  "-qm",
  "auto-sync check",
);
await synced(undefined);
await step("checkout base", () => git("checkout", "-q", base));
await step("checkout branch", () => git("checkout", "-q", "auto-sync-check"));
await step("checkout base again", () => git("checkout", "-q", base));

// Idle: CPU over a quiet minute (server process, all threads).
const cpu = () => {
  const fields = readFileSync(`/proc/${serverPid}/stat`, "utf8")
    .split(") ")[1]
    .split(" ");
  return (Number(fields[11]) + Number(fields[12])) * 10; // utime+stime, ms at 100 Hz
};
const rss = () =>
  Number(
    /VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${serverPid}/status`, "utf8"))[1],
  ) * 1024;
const idleFrom = cpu();
await new Promise((r) => setTimeout(r, 60_000));
const idleMs = cpu() - idleFrom;
console.log(
  `idle: ${idleMs} ms CPU in 60 s (${((idleMs / 60_000) * 100).toFixed(2)}%)`,
);

// Soak: an edit and its revert every ten seconds; memory each minute.
const soakMinutes = Number(soakArg ?? 0);
const memory = [];
if (soakMinutes > 0) {
  const end = performance.now() + soakMinutes * 60_000;
  let n = 10;
  let nextSample = performance.now();
  while (performance.now() < end) {
    writeFileSync(join(root, edited), inBody(original, n++));
    await synced((await status()).revision - 1);
    writeFileSync(join(root, edited), original);
    if (performance.now() >= nextSample) {
      memory.push(Math.round(rss() / 1048576));
      nextSample += 60_000;
    }
    await new Promise((r) => setTimeout(r, 10_000));
  }
  await synced(undefined);
  console.log(`memory (MiB, each minute): ${memory.join(" ")}`);
  const differences = equal();
  console.log(
    `after soak: ${differences.length ? "DIFFERENT " + JSON.stringify(differences) : "equal to cold"}`,
  );
}
writeFileSync(
  join(work, `auto-sync-${language}.json`),
  JSON.stringify({ first: first.ms, results, idleMs, memory }, null, 1),
);
await client.close();
console.log("auto-sync-check-done");
