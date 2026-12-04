// fixture-analyze.mjs BUILD ROOT [EXCLUDE...]
// Unscored. Runs the TypeScript module's analyze() once on ROOT through the
// production inventory (TypeScript module only), leaving out files whose
// relative path is listed in EXCLUDE (for controls). Prints, as one JSON
// object: the programs built, files extracted, and every file's status with
// its first diagnostic and its link count.
import { readFileSync } from "node:fs";
const [build, root, ...exclude] = process.argv.slice(2);
const { captureInventory } = await import(`${build}/dist/graph/command-snapshot.js`);
const { LanguageRegistry } = await import(`${build}/dist/graph/registry.js`);
const tsIndex = await import(`${build}/dist/graph/languages/typescript/index.js`);
const tsModule = tsIndex.default;
const { statistics } = tsIndex;
const inventory = await captureInventory(
  root,
  new LanguageRegistry([tsModule]),
  new AbortController().signal,
);
const read = (path) => readFileSync(`${root}/${path}`).toString("utf8");
const files = inventory
  .filter((entry) => entry.module === "typescript" && !exclude.includes(entry.path))
  .map((entry) => ({
    path: entry.path,
    text: read(entry.path),
    hash: entry.hash,
    module: "typescript",
    version: tsModule.version,
    result: { status: "clean", diagnostics: [], symbols: [], links: [] },
  }));
const contextFiles = inventory
  .filter((entry) => entry.context)
  .map((entry) => ({
    path: entry.path,
    text: read(entry.path),
    hash: entry.hash,
    status: "clean",
    diagnostics: [],
  }));
const before = { ...statistics };
const results = await tsModule.analyze({
  projectId: "fixture",
  files,
  contextFiles,
  changedFiles: files.map((file) => file.path),
  changedContextFiles: contextFiles.map((file) => file.path),
  firstIndex: true,
});
const list = Array.isArray(results) ? results : (results.files ?? []);
console.log(
  JSON.stringify(
    {
      excluded: exclude,
      programs: statistics.programs - before.programs,
      extracted: statistics.extracted - before.extracted,
      files: list
        .map(({ path, result }) => ({
          path,
          status: result.status,
          diagnostic: result.diagnostics[0]?.message?.slice(0, 140) ?? null,
          links: result.links?.length ?? 0,
        }))
        .sort((a, b) => a.path.localeCompare(b.path)),
    },
    null,
    1,
  ),
);
