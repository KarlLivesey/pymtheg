// SPDX-License-Identifier: MIT
// C-52 heap-jump-probe.mjs DIST ROOT STORE [MIB] : a cold index of ROOT with
// DIST's TypeScript module (an instance with a checker hook). Before every
// checker call it reads the heap in use; when it grew by at least MIB
// (default 20) since the previous call, it prints that previous call
// (method, file and line of its node) and the JavaScript stack of this
// call, which shows the module code asking. Indexing is synchronous, so a
// timer would never run. Observation only.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [dist, root, storePath, mibArg] = process.argv.slice(2);
const JUMP = Number(mibArg ?? 20) * 1048576;
const load = (path) => import(pathToFileURL(resolve(dist, path)).href);
const { indexProject, LanguageRegistry, SqliteGraphStore } =
  await load("graph/index.js");
const { typescriptModule } = await load("graph/languages/typescript/index.js");
Error.stackTraceLimit = 40;
const site = (node) => {
  try {
    const source = node?.getSourceFile();
    if (!source) return "";
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    return `${source.fileName}:${line + 1}`;
  } catch {
    return "?";
  }
};
let previous = { method: "", node: undefined };
let before = process.memoryUsage().heapUsed;
let calls = 0;
const module = typescriptModule({
  checkerFault(method, node) {
    calls++;
    const used = process.memoryUsage().heapUsed;
    if (used - before >= JUMP) {
      const stack = (new Error().stack ?? "")
        .split("\n")
        .slice(2)
        .filter((line) => line.includes("/graph/"))
        .map((line) => line.trim().replace(/\(.*\/graph\//, "(graph/"))
        .slice(0, 14);
      console.error(
        `+${Math.round((used - before) / 1048576)} MiB to ${Math.round(used / 1048576)} MiB at call ${calls}: after ${previous.method} ${site(previous.node)}`,
      );
      for (const line of stack) console.error(`    ${line}`);
    }
    before = used;
    previous = { method, node };
  },
});
const store = new SqliteGraphStore(storePath, "c52");
await indexProject(root, new LanguageRegistry([module]), store);
store.close();
console.error("finished");
