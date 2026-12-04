// SPDX-License-Identifier: MIT
// C-88 fixture: index one CommonJS `src/main.js` with a declared installed
// `runtime` package and return its stored call links by written range.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import {
  indexProject,
  LanguageRegistry,
  SqliteGraphStore,
} from "../dist/graph/index.js";
import typescript from "../dist/graph/languages/typescript/index.js";
export async function graph(t, source, extra = {}) {
  const work = await mkdtemp(join(tmpdir(), "pym-zero-comma-")),
    root = join(work, "project");
  t.after(() => rm(work, { recursive: true, force: true }));
  const files = {
    "package.json": '{"name":"fixture","type":"commonjs"}',
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        allowJs: true,
        checkJs: true,
        strict: true,
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
      },
      include: ["src"],
    }),
    "src/api.ts": "export function called() {}\nexport class C {}\n",
    "src/main.js": source,
    "node_modules/runtime/package.json":
      '{"name":"runtime","version":"1.0.0","types":"index.d.ts"}',
    "node_modules/runtime/index.d.ts":
      "export declare function jsx(...args: unknown[]): object;\nexport declare namespace nested { function jsx(): object; }\n",
    ...extra,
  };
  for (const [path, text] of Object.entries(files)) {
    const p = join(root, path);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, text);
  }
  const store = new SqliteGraphStore(join(work, "graph.sqlite"), "zero-comma");
  t.after(() => store.close());
  const report = await indexProject(
    root,
    new LanguageRegistry([typescript]),
    store,
  );
  assert.deepEqual(
    [...report.errors, ...report.analysisErrors, ...report.resolutionErrors],
    [],
  );
  const calls = store
    .moduleLinks("typescript")
    .filter((l) => l.file === "src/main.js" && l.kind === "calls");
  const at = (text) => {
    const start = source.indexOf(text);
    assert.ok(start >= 0);
    const found = calls.filter(
      (l) => l.range.start === start && l.range.end === start + text.length,
    );
    assert.equal(found.length, 1, text);
    return found[0];
  };
  return { store, report, calls, at, root };
}
/** What Node prints when it runs the fixture's main file. */
export const run = (root) =>
  execFileSync(process.execPath, [join(root, "src/main.js")], {
    encoding: "utf8",
  }).trim();
