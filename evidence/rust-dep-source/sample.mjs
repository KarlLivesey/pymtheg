// SPDX-License-Identifier: MIT
// node sample.mjs <scratch> <diff.jsonl> <seed> [n]
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
const [scratch, diff, seed, n = "30"] = process.argv.slice(2);
const run = JSON.parse(readFileSync(join(scratch, "run.json"), "utf8"));
const list = Array.isArray(run) ? run : run.results ?? run.repos ?? [];
const attempt = new Map(list.map((r) => [r.id, join(scratch, r.attempt, "checkout")]));
const gained = readFileSync(diff, "utf8").trim().split("\n").map(JSON.parse).filter((x) => x.change === "gained");
const h = (x) => createHash("sha256").update(`${seed}|${x.id}|${x.key}`).digest("hex");
gained.sort((a, b) => (h(a) < h(b) ? -1 : 1));
const picked = [], seen = new Set();
for (const x of gained) if (!seen.has(x.id)) { seen.add(x.id); picked.push(x); }
for (const x of gained) if (picked.length < +n && !picked.includes(x)) picked.push(x);
for (const x of picked.slice(0, +n)) {
  const [file, kind, name, start] = x.key.split("|");
  const text = readFileSync(join(attempt.get(x.id), file), "utf8");
  const line = text.slice(0, +start).split("\n").length;
  const src = text.split("\n")[line - 1].trim().slice(0, 110);
  console.log(`${x.id} ${file}:${line} [${kind} ${name}] -> ${x.branch.target}\n    ${src}`);
}
