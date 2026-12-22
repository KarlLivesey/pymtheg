// SPDX-License-Identifier: MIT
// Child process for test/graph-write-ahead-log.test.mjs: runs `graph index`
// on <root> with the fixture module and kills itself with SIGKILL at <point>.
// usage: node graph-kill-child.mjs <root> <point>
//   open      writable store opened, before any write
//   file      inside the second file's write transaction
//   resolved  resolution written, completion record not yet written
//   complete  completion record committed, store not yet closed
//   none      not killed: prints "not killed" when the index returns
import { executeGraph } from "../dist/graph/commands.js";
import { languageRegistry } from "../dist/graph/registry.js";
import { stopPoints } from "../dist/graph/store.js";
import { fixtureModule } from "./graph-kill-fixture.ts";
const [root, point] = process.argv.slice(2);
const kill = () => process.kill(process.pid, "SIGKILL");
const points = {
  open: "begin",
  file: "wrote",
  resolved: "finish",
  complete: "published",
};
if (point !== "none") {
  if (!points[point]) throw Error("unknown kill point " + point);
  let files = 0;
  stopPoints.reached = (reached) => {
    if (reached !== points[point]) return;
    // The second file is written; its transaction is open.
    if (point !== "file" || ++files === 2) kill();
  };
}
await executeGraph(
  { command: "index", root },
  { registry: languageRegistry([fixtureModule()]) },
);
process.stdout.write("not killed\n");
