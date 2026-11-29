// SPDX-License-Identifier: MIT
// C-43: the mutation table for the change note, from mutate.mjs's output.
//   node evidence/c-43/mutation-table.mjs evidence/c-43/mutation-table.json
import { readFileSync } from "node:fs";

/** Why a row that survives cannot fire; any other survivor is reported bare. */
const NOTES = {
  "gate: no symbol":
    "never reached: the join already gives `none:no-graph-symbol`",
  "gate: source-only library":
    "decide phase: never reached; the analysis cannot see source-only library targets (the resolve-phase row is the gate)",
  "gate: outside the candidate set":
    "never reached in compiling code: the analysis has a candidate set only for a complete lookup with several definitions (the listed-twins row is the gate)",
  "review of 90c66e77, 7: outside dependencies' files in the key":
    "redundant since Sol 3: the resolved package folders also put these files in the key (that row is caught), so removing this listing alone changes no key",
};

const { control, rows } = JSON.parse(readFileSync(process.argv[2], "utf8"));
const lines = [
  `The unmutated tree passes all ${control.ran} tests` +
    (control.failed.length ? ` but ${control.failed.length} (${control.failed.join("; ")})` : "") +
    ".",
  "",
  "| Mutation | Result | Failing tests | Note |",
  "| --- | --- | ---: | --- |",
];
const unexplained = [];
for (const r of rows) {
  const result = r.error ? `error: ${r.error}` : r.caught ? "caught" : "survives";
  if (!r.error && !r.caught && !NOTES[r.name]) unexplained.push(r.name);
  lines.push(
    `| ${r.name.replaceAll("|", "\\|")} | ${result} | ${r.failed?.length ?? 0} | ${r.caught ? "" : (NOTES[r.name] ?? "")} |`,
  );
}
console.log(lines.join("\n"));
if (unexplained.length) console.error(`unexplained survivors: ${unexplained.join("; ")}`);
if (rows.some((r) => r.error)) console.error("rows with errors");
