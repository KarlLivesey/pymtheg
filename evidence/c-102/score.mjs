import { exportRefresh } from "../../scripts/sweep/coverage-refresh-export.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [input, out] = process.argv.slice(2);
exportRefresh(
  {
    mode: "installed",
    release: { sha256: "c102-read-only-retained-graph" },
    repos: [
      {
        id: "drizzle-team/drizzle-orm",
        language: "typescript",
        commit: "3bcb6a27ec1f4f1602aeeb0af2f5aec61010d72d",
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
    externalPackageCalls: repo.inventory
      .filter(
        (x) =>
          x[0] === "typescript" &&
          x[1] === "calls" &&
          x[2] === "unresolved" &&
          x[3][0] === "external-package",
      )
      .reduce((n, x) => n + x[4], 0),
  }),
);
