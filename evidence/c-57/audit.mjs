// SPDX-License-Identifier: MIT
// C-57: the changed links of a link-diff.mjs output, each with its source
// line and its targets' lines read from the pin, for a hand audit. With a
// seed and a count, a seeded sample of them (else all), in a fixed order.
//   node evidence/c-57/audit.mjs <diff.json> <pin dir> [seed count]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { rng } from "../../scripts/reindex/fuzz-order.mjs";

const [diff, root, seedArg, countArg] = process.argv.slice(2);
if (!root) throw Error("usage: audit.mjs <diff.json> <pin dir> [seed count]");
const texts = new Map();
/** 1-based line and its text at a source offset. */
function at(file, offset) {
  if (!texts.has(file)) texts.set(file, readFileSync(join(root, file), "utf8"));
  const text = texts.get(file);
  const line = text.slice(0, offset).split("\n").length;
  return `${file}:${line}: ${text.split("\n")[line - 1].trim()}`;
}
const place = (t) =>
  t && typeof t === "object" && t.range ? at(t.file, t.range.start) : t;
const describe = (s) =>
  !s
    ? "(no such link)"
    : `${s.resolution}${s.uncertainty ? ` (${s.uncertainty})` : ""} ${
        s.resolution === "resolved" ? place(s.target) : (s.target ?? "")
      }${s.candidates.length ? ` candidates: ${s.candidates.map(place).join(" | ")}` : ""}`;
let changes = JSON.parse(readFileSync(diff, "utf8")).changes;
if (countArg) {
  const r = rng(Number(seedArg));
  changes = r.shuffle(changes).slice(0, Number(countArg));
}
for (const c of changes) {
  console.log(`[${c.change}] ${c.kind} ${c.name}`);
  console.log(`  site   ${c.range ? at(c.file, c.range.start) : c.file}`);
  console.log(`  before ${describe(c.before)}`);
  console.log(`  after  ${describe(c.after)}`);
}
