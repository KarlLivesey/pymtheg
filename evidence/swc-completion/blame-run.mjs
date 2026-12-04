// blame-run.mjs BUILD ROOT FAIL_LIST OUT
// Unscored scratch experiment: one declaration-blame variant. Runs the
// TypeScript module's analyze() once on ROOT (production inventory, sorted,
// one inferred program, default heap). FAIL_LIST is a file with one path
// per line, or "-" for the baseline. Each listed path fails through the
// module's existing syntaxFault test hook. That hook throws inside the
// syntax-phase check, so the file takes the existing compiler-failure
// category with this experiment's reason and is left out of the next build,
// which C-52 builds on a fresh host. No product code changes.
// Writes OUT as JSON: programs built, files extracted, each file's status and
// first diagnostic, and each analysis link's site and outcome.
// With TRACE_SECONDS, the module's checkerFault test hook records the file of
// every node the module asks the checker about. After TRACE_SECONDS it
// writes OUT with the time spent per asked file so far, and stops.
import { readFileSync, writeFileSync } from "node:fs";
import { relative } from "node:path";
export const REASON =
  "merged export: a namespace and a property assignment in different script files declare the same member";
const [build, root, failList, out] = process.argv.slice(2);
const fail = new Set(
  failList === "-" ? [] : readFileSync(failList, "utf8").split("\n").filter(Boolean),
);
const { captureInventory } = await import(`${build}/dist/graph/command-snapshot.js`);
const { LanguageRegistry } = await import(`${build}/dist/graph/registry.js`);
const tsIndex = await import(`${build}/dist/graph/languages/typescript/index.js`);
const { statistics, typescriptModule } = tsIndex;
const traceLimit = Number(process.env.TRACE_SECONDS ?? 0) * 1000;
const traced = new Map();
let tracedFile;
let tracedSince = Date.now();
const traceStarted = Date.now();
const checkerFault = (method, node) => {
  const file = node?.getSourceFile?.()?.fileName;
  const now = Date.now();
  if (file !== undefined && file !== tracedFile) {
    if (tracedFile) traced.set(tracedFile, (traced.get(tracedFile) ?? 0) + now - tracedSince);
    tracedFile = file;
    tracedSince = now;
  }
  if (now - traceStarted < traceLimit) return;
  if (tracedFile) traced.set(tracedFile, (traced.get(tracedFile) ?? 0) + now - tracedSince);
  const byFile = [...traced]
    .map(([name, ms]) => [relative(root, name.replace(/^\/+/, "/")), ms])
    .sort((a, b) => b[1] - a[1]);
  writeFileSync(
    out,
    JSON.stringify({ failed: [...fail].sort(), traceSeconds: traceLimit / 1000, programs: statistics.programs, extracted: statistics.extracted, msByAskedFile: byFile.slice(0, 40) }),
  );
  console.log(`${out}: trace limit, programs ${statistics.programs}, extracted ${statistics.extracted}`);
  process.exit(0);
};
const tsModule = typescriptModule({
  syntaxFault(path) {
    if (fail.has(path)) throw Error(REASON);
  },
  ...(traceLimit ? { checkerFault } : {}),
});
const inventory = await captureInventory(
  root,
  new LanguageRegistry([tsModule]),
  new AbortController().signal,
);
const read = (path) => readFileSync(`${root}/${path}`).toString("utf8");
const files = inventory
  .filter((entry) => entry.module === "typescript")
  .map((entry) => ({
    path: entry.path,
    text: read(entry.path),
    hash: entry.hash,
    module: "typescript",
    version: tsModule.version,
    result: { status: "clean", diagnostics: [], symbols: [], links: [] },
  }));
const missing = [...fail].filter((path) => !files.some((file) => file.path === path));
if (missing.length) throw Error(`not in the inventory: ${missing.join(", ")}`);
const contextFiles = inventory
  .filter((entry) => entry.context)
  .map((entry) => ({
    path: entry.path,
    text: read(entry.path),
    hash: entry.hash,
    status: "clean",
    diagnostics: [],
  }));
const started = Date.now();
const results = await tsModule.analyze({
  projectId: "blame",
  files,
  contextFiles,
  changedFiles: files.map((file) => file.path),
  changedContextFiles: contextFiles.map((file) => file.path),
  firstIndex: true,
});
const list = Array.isArray(results) ? results : (results.files ?? []);
const outcome = (data = {}) => ({
  targets: (data.targets ?? []).map((target) => `${target.file}#${target.key}`).sort(),
  library: (data.libraryFacts ?? []).map((fact) => JSON.stringify(fact)).sort(),
  reason: data.reason ?? null,
});
writeFileSync(
  out,
  JSON.stringify({
    failed: [...fail].sort(),
    programs: statistics.programs,
    extracted: statistics.extracted,
    seconds: (Date.now() - started) / 1000,
    files: Object.fromEntries(
      list
        .map(({ path, result }) => [
          path,
          {
            status: result.status,
            diagnostic: result.diagnostics[0]?.message?.slice(0, 200) ?? null,
            sites: result.links.map((link) => ({
              site: `${link.kind}@${link.range.start}-${link.range.end}`,
              name: link.targetName,
              ...outcome(link.data),
            })),
          },
        ])
        .sort(([a], [b]) => a.localeCompare(b)),
    ),
  }),
);
console.log(`${out}: programs ${statistics.programs}, extracted ${statistics.extracted}`);
