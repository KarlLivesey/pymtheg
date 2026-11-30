// SPDX-License-Identifier: MIT
// C-46 review 6: lists every rule this chunk adds, mechanically: each added
// line (against BASE) in the chunk's source files that is a guard or a
// route — an `if (…) <stmt>;` on one line, or a bare `return …;`,
// `continue;`, `opaque = true;`, `unreadableRollup.add(…);`,
// `incompleteConfigs.add(…);` or `dependents = undefined;` — with the
// mutation that disables it. Writes JSON: [{ file, line, text, mutant }].
// Run in a git checkout: `node mutation-list.mjs BASE > list.json`.
import { execFileSync } from "node:child_process";

const base = process.argv[2];
const files = [
  "src/graph/languages/typescript/entry-convention.ts",
  "src/graph/languages/typescript/entry-build.ts",
  "src/graph/languages/typescript/workspace-entries.ts",
  "src/graph/languages/typescript/project.ts",
  "src/graph/languages/typescript/index.ts",
];
const statement =
  /^(\s*)(return\b[^;]*;|continue;|opaque = true;|unreadableRollup\.add\([^;]*\);|incompleteConfigs\.add\([^;]*\);|dependents = undefined;)\s*$/;
const guarded = /^(\s*)if \((.*)\) (return\b[^;]*;|continue;|opaque = true;|unreadableRollup\.add\([^;]*\);|incompleteConfigs\.add\([^;]*\);)\s*$/;
const out = [];
for (const file of files) {
  const diff = execFileSync("git", ["diff", "-U0", `${base}...HEAD`, "--", file], {
    encoding: "utf8",
  });
  let line = 0;
  for (const row of diff.split("\n")) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(row);
    if (hunk) {
      line = Number(hunk[1]);
      continue;
    }
    if (row.startsWith("+++") || row.startsWith("---")) continue;
    if (!row.startsWith("+")) continue;
    const text = row.slice(1);
    const here = line++;
    let mutant;
    let match = guarded.exec(text);
    if (match) mutant = `${match[1]}if (false && (${match[2]})) ${match[3]}`;
    else if ((match = statement.exec(text))) {
      // A bare `return x;` ends a branch: without it the code falls through.
      // A `return` that is the function's value is replaced by `undefined`
      // only when it returns something; `continue` becomes a no-op.
      const body = match[2];
      if (body === "continue;") mutant = `${match[1]}{}`;
      // A guard's constant return (`return false;`, `return "conflicting";`)
      // is disabled by falling through: `return undefined` would be the same
      // falsy answer for `return false`.
      else if (/^return (?:false|true|undefined|"conflicting"|"none");$/.test(body))
        mutant = `${match[1]}{}`;
      else if (body.startsWith("return") && body !== "return;")
        mutant = `${match[1]}return undefined as never;`;
      else mutant = `${match[1]}{}`;
    }
    if (mutant) out.push({ file, line: here, text, mutant });
  }
}
console.log(JSON.stringify(out, null, 1));
