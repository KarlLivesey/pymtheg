// SPDX-License-Identifier: MIT
// Row-for-row comparison of two cold stores (scripts/reindex/cold-once.mjs,
// same project id): main, then this build. Allowed differences only: the
// TypeScript module version and the inferred program's name
// (`loadedBy` "(inferred)" -> "(inferred) <first file>", `inferredProgram`).
//   node evidence/ts-split-inferred/identity.mjs <main.sqlite> <build.sqlite>
import { compareRows, storeRows } from "../../scripts/reindex/dump.mjs";

const [main, build] = process.argv.slice(2);
const normal = (rows) => ({
  ...rows,
  graph_files: rows.graph_files.map((line) => {
    const row = JSON.parse(line);
    const file = JSON.parse(row.body);
    if (file.module !== "typescript") return line;
    file.version = file.version.replace(/^\d+(?:\+[0-9a-f]+)?\+/, "N+");
    const data = file.result?.data;
    if (data) {
      if (typeof data.analyzer === "string")
        data.analyzer = data.analyzer.replace(/^\d+(?:\+[0-9a-f]+)?\+/, "N+");
      delete data.inferredProgram;
      if (Array.isArray(data.loadedBy))
        data.loadedBy = [
          ...new Set(
            data.loadedBy.map((name) =>
              name.startsWith("(inferred) ") ? "(inferred)" : name,
            ),
          ),
        ].sort();
    }
    return JSON.stringify({ ...row, body: JSON.stringify(file) });
  }),
  graph_parse_failures: rows.graph_parse_failures.map((line) => {
    const row = JSON.parse(line);
    if (row.module === "typescript")
      row.version = row.version.replace(/^\d+(?:\+[0-9a-f]+)?\+/, "N+");
    return JSON.stringify(row);
  }),
});
const differences = compareRows(
  normal(storeRows(main)),
  normal(storeRows(build)),
);
console.log(JSON.stringify(differences, null, 1));
process.exitCode = differences.length ? 1 : 0;
