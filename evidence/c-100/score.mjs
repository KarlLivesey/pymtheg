import { exportRefresh } from "../../scripts/sweep/coverage-refresh-export.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [input, out] = process.argv.slice(2);
exportRefresh(
  {
    mode: "installed",
    release: { sha256: "c100-read-only-retained-graph" },
    repos: [
      {
        id: "rollup/rollup",
        language: "typescript",
        commit: "c728cb2481bc0ef4cc29f59c5a3df2ca01f8e5c1",
        outcome: "finished",
      },
    ],
  },
  out,
  () => input,
);
const r = JSON.parse(readFileSync(out)),
  repo = r.repos[0];
console.log(
  JSON.stringify({
    counts: repo.counts,
    noSymbolCalls: repo.inventory
      .filter(
        (x) =>
          x[0] === "typescript" &&
          x[1] === "calls" &&
          x[2] === "unresolved" &&
          x[3][0] === "no-symbol",
      )
      .reduce((n, x) => n + x[4], 0),
  }),
);
