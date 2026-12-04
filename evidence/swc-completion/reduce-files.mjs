// reduce-files.mjs BUILD ROOT LIST
// Delta debugging (ddmin) over the relative paths in LIST: finds a
// 1-minimal subset for which inner-trace.mjs still reports a first warm-up
// throw whose message contains MATCH (default "Unhandled declaration kind").
// Each test is a fresh process, so a fresh program and checker. Prints the
// subset and the number of tests.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const [build, root, listFile] = process.argv.slice(2);
const match = process.env.MATCH ?? "Unhandled declaration kind";
const trace = fileURLToPath(new URL("./inner-trace.mjs", import.meta.url));
let tests = 0;
const fails = (subset) => {
  tests++;
  const out = execFileSync(process.execPath, [trace, build, root, ...subset], {
    maxBuffer: 1 << 28,
  }).toString();
  return out.includes('"firstThrow": {') && out.includes(match);
};
let current = readFileSync(listFile, "utf8").split("\n").filter(Boolean);
if (!fails(current)) throw Error("the full list does not reproduce");
let parts = 2;
while (current.length >= 2) {
  const size = Math.ceil(current.length / parts);
  const chunks = [];
  for (let i = 0; i < current.length; i += size) chunks.push(current.slice(i, i + size));
  let reduced = false;
  for (const chunk of chunks)
    if (fails(chunk)) {
      current = chunk;
      parts = 2;
      reduced = true;
      break;
    }
  if (!reduced)
    for (const chunk of chunks) {
      const complement = current.filter((path) => !chunk.includes(path));
      if (complement.length && fails(complement)) {
        current = complement;
        parts = Math.max(parts - 1, 2);
        reduced = true;
        break;
      }
    }
  if (!reduced) {
    if (parts >= current.length) break;
    parts = Math.min(current.length, parts * 2);
  }
}
console.log(JSON.stringify({ tests, minimal: current }, null, 1));
