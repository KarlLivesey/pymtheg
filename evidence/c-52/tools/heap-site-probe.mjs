// SPDX-License-Identifier: MIT
// C-52 heap-site-probe.mjs DIST ROOT STORE : a cold index of ROOT with
// DIST's TypeScript module (an instance with a checker hook), printing on
// stderr, each time the heap in use passes another 200 MiB, the checker
// method being called and the file and position of its node: where the
// heap grows. Indexing is synchronous, so a timer would never run.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [dist, root, storePath] = process.argv.slice(2);
const load = (path) => import(pathToFileURL(resolve(dist, path)).href);
const { indexProject, LanguageRegistry, SqliteGraphStore } =
  await load("graph/index.js");
const { typescriptModule } = await load("graph/languages/typescript/index.js");
const STEP = 200 * 1048576;
let next = STEP;
let calls = 0;
const module = typescriptModule({
  checkerFault(method, node) {
    if (++calls % 2000) return;
    const used = process.memoryUsage().heapUsed;
    if (used < next) return;
    next = used + STEP;
    let where = "";
    try {
      const source = node?.getSourceFile();
      if (source)
        where = `${source.fileName}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;
    } catch {
      where = "?";
    }
    console.error(
      `heap ${Math.round(used / 1048576)} MiB, call ${calls}: ${method} ${where}`,
    );
  },
});
const store = new SqliteGraphStore(storePath, "c52");
await indexProject(root, new LanguageRegistry([module]), store);
store.close();
console.error("finished");
