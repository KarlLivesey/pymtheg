// SPDX-License-Identifier: MIT
// Child process for test/graph-reindex-kill.test.mjs: runs `graph index` on
// <root> with the production language modules and kills itself with SIGKILL
// right after the <n>th commit of its store. Prints "not killed <commits>
// scoped <files>" when the index returns first, with the number of Rust files
// it re-decided alone (C-36), followed by the number of scoped TypeScript
// analyses (C-38). With [batch rows] a transaction ends after that many rows,
// so a small fixture has several.
// usage: node graph-reindex-kill-child.mjs <root> <n> [batch rows]
import { executeGraph } from "../dist/graph/commands.js";
import { stopPoints, storeSettings } from "../dist/graph/store.js";
import { statistics } from "../dist/graph/languages/typescript/index.js";
import { graphWork } from "../dist/graph/work.js";

const [root, limit, batchRows] = process.argv.slice(2);
if (batchRows) storeSettings.writeBatchRows = Number(batchRows);
let commits = 0;
stopPoints.reached = (point) => {
  if (point === "committed" && ++commits === Number(limit))
    process.kill(process.pid, "SIGKILL");
};
await executeGraph({ command: "index", root });
// C-36: how many Rust files the unkilled run re-decided alone.
process.stdout.write(
  `not killed ${commits} scoped ${graphWork.counts["analyze.rust.scopedFiles"] ?? 0} typescript scoped ${statistics.scoped}\n`,
);
