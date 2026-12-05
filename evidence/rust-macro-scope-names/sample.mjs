// Fixed-seed sample of newly definite links with their source line.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
const [scratch, n = "30", seed = "rmsn-1"] = process.argv.slice(2);
const rows = readFileSync(join(scratch, "cmp/gained.jsonl"), "utf8").split("\n").filter(Boolean).map(JSON.parse);
const h = (x) => createHash("sha256").update(`${seed}|${x.repo}|${x.key}`).digest("hex");
rows.sort((a, b) => (h(a) < h(b) ? -1 : 1));
const perRepo = new Map(), out = [];
for (const r of rows) { if ((perRepo.get(r.repo) ?? 0) >= 3) continue; perRepo.set(r.repo, (perRepo.get(r.repo) ?? 0) + 1); out.push(r); if (out.length >= Number(n)) break; }
const repos = JSON.parse(readFileSync(join(scratch, "rust.json"), "utf8"));
for (const r of out) {
  const repo = repos.find((x) => x.id === r.repo);
  const dir = join(scratch, "work", repo.id, repo.commit);
  const co = readdirSync(dir).map((a) => join(dir, a, "checkout")).find(existsSync);
  const [file, kind, start, , name] = r.key.split("|");
  const text = readFileSync(join(co, file), "utf8");
  const bytes = Buffer.from(text);
  const line = text.slice(0, Number(start)).split("\n").length;
  console.log(`${r.repo} ${file}:${line} ${kind} ${name} -> ${r.value}${r.assumes?.length ? " ASSUMED " + JSON.stringify(r.assumes) : ""}\n    ${text.split("\n")[line - 1].trim().slice(0, 150)}`);
}
