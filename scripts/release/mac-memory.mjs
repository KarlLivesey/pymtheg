// Temporary: see .github/workflows/mac-memory.yml. One build (argument 1): what it reads, a small index, an edit under auto-sync.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, totalmem, freemem } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
const [, , build, name] = process.argv, dist = resolve(build, "dist");
const load = (p) => import(pathToFileURL(join(dist, p)).href);
const root = join(tmpdir(), "mac-memory-" + name), trace = root + ".jsonl", metrics = root + ".json";
for (const p of [root, trace, metrics, root + ".sqlite"]) rmSync(p, { recursive: true, force: true });
let characters = 0;
for (let g = 0; g < 8; g++) {
  mkdirSync(join(root, `p${g}`), { recursive: true });
  writeFileSync(join(root, `p${g}/tsconfig.json`), '{"compilerOptions":{"strict":true}}');
  for (let f = 0; f < 80; f++) {
    let text = f ? `import { a0, C0 } from "./f0";\n` : "export const a0 = (n: number) => n; export class C0 { run() { return 1; } }\n";
    for (let i = 1; i < 16; i++) text += `export function a${i}(n: number) { const c = new C${i}(); return a${i - 1}(n) + c.run(); }\nexport class C${i} extends C0 { step${i}() { return [${i}].map((x) => x + this.run()); } }\n`;
    text += "// a line of nothing but text, for its length\n".repeat(150);
    characters += text.length; writeFileSync(join(root, `p${g}/f${f}.ts`), text);
  }
}
const mb = (n) => Math.round(n / 2 ** 20);
const { usableMemory } = await load("graph/usable-memory.js"), { processesFor } = await load("graph/parse-pool.js"), { analysisWorkers } = await load("graph/languages/typescript/analysis-parallel.js");
const t = performance.now(), usable = usableMemory(), ms = performance.now() - t;
console.log(`${name}: total ${mb(totalmem())} MB, free ${mb(freemem())}, usable ${mb(usable)} (read in ${ms.toFixed(1)} ms); parse processes for 640 files ${processesFor({ files: 640, characters })?.count ?? 0}, for 4,000 ${processesFor({ files: 4000, characters: 4e7 })?.count ?? 0}; analysis workers at most ${analysisWorkers(8, 640)}`);
const started = performance.now(), u = process.resourceUsage();
const r = spawnSync(process.execPath, [resolve(build, "scripts/reindex/cold-once.ts"), dist, root, root + ".sqlite", "same", metrics], { encoding: "utf8" });
if (r.status) console.log(r.stderr.slice(-600));
const { counts, wallMs } = JSON.parse(readFileSync(metrics, "utf8"));
console.log(`${name}: index of 640 files (${(characters / 1e6).toFixed(1)} M characters) ${(wallMs / 1000).toFixed(1)} s wall; analysis workers started ${counts["analyze.typescript.workers"] ?? 0}, outlined in workers ${counts["outline.typescript.inWorkers"] ?? 0}`);
spawnSync(process.execPath, [join(dist, "cli/main.js"), "init", root, "--source-only"]);
const server = spawn(process.execPath, [join(dist, "cli/main.js"), "mcp", root], { cwd: root, stdio: ["pipe", "ignore", "inherit"], env: { ...process.env, PYMTHEG_AUTO_SYNC: "1", PYMTHEG_GRAPH_DAEMON: "0", PYMTHEG_AUTO_SYNC_TRACE: trace } });
const lines = () => (existsSync(trace) ? readFileSync(trace, "utf8").trim().split("\n").filter(Boolean) : []);
for (let edit = 0; edit < 3; edit++) {
  while (lines().length <= edit) await new Promise((done) => setTimeout(done, 100));
  const sync = JSON.parse(lines()[edit]);
  console.log(`${name}: ${edit ? "sync after edit " + edit : "first sync"} ${(sync.ms / 1000).toFixed(1)} s, ${sync.state}, worker ended ${sync.workerEnded}, live ${mb(sync.memory?.liveBytes ?? 0)} MB`);
  appendFileSync(join(root, "p0/f79.ts"), `export const edit${edit} = ${edit};\n`);
}
server.kill();
