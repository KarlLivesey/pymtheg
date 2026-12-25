// C-45 review: another process's complete `graph index` of <root> with the
// table module, run inside a session run's window before its baseline.
import { executeGraph } from "../../../dist/graph/commands.js";
import { languageRegistry } from "../../../dist/graph/index.js";
import { tableModule } from "./table-module.mjs";

const response = await executeGraph(
  { command: "index", root: process.argv[2] },
  // It takes no notice of the index it runs inside of, as an older release.
  { registry: languageRegistry([tableModule]), indexLock: false },
);
process.stdout.write(JSON.stringify({ complete: response.sync.complete }));
