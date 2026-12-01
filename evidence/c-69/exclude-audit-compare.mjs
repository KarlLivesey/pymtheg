// SPDX-License-Identifier: MIT
// C-69: compares the graph's reading of each audited `exclude` entry with
// Deno 2.9.8's discovery in deno-exclude-audit.txt.
// Usage: node exclude-audit-compare.mjs <dist deno.js> <audit.txt> [files]
// `files` is the audit's fixture, comma-separated (default: the files of
// deno-exclude-audit.sh).
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const [module, audit, fileList] = process.argv.slice(2);
const { denoImports } = await import(pathToFileURL(module));
const files = fileList
  ? fileList.split(",")
  : ["pkg/chapter/main.ts", "pkg/ch/ter/main.ts", "pkg/x/main.ts", "pkg/deep/x/main.ts", "other.ts"];
let agree = 0, conservative = 0, wrong = 0;
for (const line of readFileSync(audit, "utf8").split("\n").slice(1)) {
  // Each audit line starts with the entry as a JSON string.
  const match = /^("(?:[^"\\]|\\.)*")\s+exit=(\d+) (.*)$/.exec(line);
  if (!match) continue;
  const [, quoted, , result] = match;
  const pattern = JSON.parse(quoted);
  const denoExcluded = result.startsWith("rejected")
    ? new Set()
    : new Set(files.filter((file) => !result.split(" ").includes(file)));
  const text = JSON.stringify({ exclude: [pattern, "keep.ts"] });
  const select = denoImports([{ path: "deno.json", text, status: "clean" }], () => true).select;
  const graphExcluded = new Set(files.filter((file) => select("bare-name", file) === "bare-name"));
  const extra = [...graphExcluded].filter((file) => !denoExcluded.has(file));
  const missing = [...denoExcluded].filter((file) => !graphExcluded.has(file));
  const verdict = extra.length ? "WRONG: graph excludes what Deno discovers" : missing.length ? "conservative: graph keeps Deno's route" : "same";
  if (extra.length) wrong++; else if (missing.length) conservative++; else agree++;
  console.log(`${JSON.stringify(pattern).padEnd(22)} deno=${result.startsWith("rejected") ? "rejected" : [...denoExcluded].join(",") || "-"} graph=${[...graphExcluded].join(",") || "-"} ${verdict}`);
}
console.log(`same ${agree}, conservative ${conservative}, wrong ${wrong}`);
if (wrong) process.exitCode = 1;
