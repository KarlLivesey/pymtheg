// Reconstruct metadata only: no checker, extraction, publication or cache edits.
import assert from "node:assert/strict";
import { writeFileSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
const [graph, release, censusPath, out] = process.argv.slice(2);
const hash = (text) => createHash("sha256").update(text).digest("hex");
const census = JSON.parse(readFileSync(censusPath));
const db = new DatabaseSync(graph, { readOnly: true });
const files = db
  .prepare(
    "SELECT json_extract(body,'$.path') path,json_extract(body,'$.text') text,json_extract(body,'$.hash') hash,json_extract(body,'$.module') module,json_extract(body,'$.version') version,json_extract(body,'$.result.status') status,json_extract(body,'$.result.failureKind') kind,json_extract(body,'$.result.diagnostics') diagnostics,json_extract(body,'$.result.data') data FROM graph_files ORDER BY path",
  )
  .all()
  .filter((f) => f.module === "typescript")
  .map((f) => ({
    ...f,
    result: {
      status: f.status,
      ...(f.kind ? { failureKind: f.kind } : {}),
      diagnostics: JSON.parse(f.diagnostics),
      symbols: [],
      links: [],
      ...(f.data ? { data: JSON.parse(f.data) } : {}),
    },
  }));
const readable = files.filter(
  (f) => hash(Buffer.from(f.text, "utf8")) === f.hash,
);
const contexts = db
  .prepare("SELECT body FROM graph_contexts ORDER BY path")
  .all()
  .map((r) => JSON.parse(r.body));
const { projectModel } = await import(
  pathToFileURL(release + "/dist/graph/languages/typescript/project.js")
);
const model = projectModel(
  readable,
  contexts.filter((c) => !c.dependency),
);
const markers = new Set(
  db
    .prepare("SELECT path FROM graph_parse_failures")
    .all()
    .map((r) => r.path),
);
const retried = readable.filter(
  (f) => f.status === "failed" && !markers.has(f.path),
);
const failed = (message) => ({
  status: "failed",
  diagnostics: [{ message }],
  symbols: [],
  links: [],
});
const checks = retried.map((f) => {
  const message = model.failures.get(f.path);
  return {
    path: f.path,
    kind: f.kind ?? "unclassified",
    diagnostics: f.result.diagnostics,
    modelFailure: message ?? null,
    exact:
      message !== undefined &&
      JSON.stringify(failed(message)) === JSON.stringify(f.result),
    invalid: f.result.data?.invalid === true,
    loadedBy: f.result.data?.loadedBy ?? null,
  };
});
const nonmatches = new Set(census.js.nonReproduced.map((f) => f.path));
const certifiedJS = new Set(
  retried
    .filter(
      (f) => /\.[cm]?jsx?$/.test(f.path) && !nonmatches.has(f.path) && f.text,
    )
    .map((f) => f.path),
);
const count = (xs, key) =>
  Object.fromEntries([...Map.groupBy(xs, key)].map(([k, v]) => [k, v.length]));
const digest = (entries) =>
  hash(
    JSON.stringify(entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
  );
function digestGuard(certified) {
  const changed = new Set(
    retried.filter((f) => !certified.has(f.path)).map((f) => f.path),
  );
  const kept = readable.filter((f) => !changed.has(f.path));
  const recorded = kept[0]?.result.data?.failedFilesDigest;
  const expected = digest(
    [
      ...kept.filter((f) => f.result.data?.invalid === true),
      ...readable.filter((f) => changed.has(f.path)),
    ].map((f) => [f.path, f.hash]),
  );
  return {
    changed: changed.size,
    recorded: recorded ?? null,
    expected,
    equal: recorded === expected,
    allKeptAnalyzerAndDigest: kept.every(
      (f) =>
        f.result.data?.analyzer === f.version &&
        f.result.data?.failedFilesDigest === recorded,
    ),
    firstChanged: checks.filter((c) => changed.has(c.path)).slice(0, 3),
  };
}
const affected = new Set(census.js.nonReproduced.map((f) => f.path));
const exceptional = [
  ...affected,
  ...checks
    .filter((c) => !c.exact && !/\.[cm]?jsx?$/.test(c.path))
    .map((c) => c.path),
];
const owner = (f) => ({
  path: f,
  config: model.owner.get(f)?.config ?? null,
  options: model.owner.get(f)?.options ?? null,
  tiedConfigs: model.ties.get(f)?.map((g) => g.config) ?? [],
  renamed: model.renames.has(f),
});
const result = {
  compiler: census.compiler,
  typescriptFiles: files.length,
  readable: readable.length,
  unreadable: files
    .filter((f) => !readable.includes(f))
    .map((f) => ({
      path: f.path,
      hash: f.hash,
      diagnostics: f.result.diagnostics,
    })),
  groups: model.groups.map((g) => ({
    config: g.config,
    roots: g.roots.length,
    options: g.options,
    failure: g.failure ?? null,
  })),
  modelFailureCount: model.failures.size,
  retried: retried.length,
  retriedKinds: count(checks, (c) => c.kind),
  exactModelReproductions: checks.filter((c) => c.exact).length,
  firstNonReproduced: checks.find((c) => !c.exact),
  afterDiagnosticBothOptionsCertification: {
    certifiedJS: certifiedJS.size,
    remaining: checks.filter((c) => !certifiedJS.has(c.path)).length,
    firstNonReproduced: checks.find(
      (c) => !c.exact && !certifiedJS.has(c.path),
    ),
  },
  digestGuard: digestGuard(new Set()),
  hypotheticalDigestGuard: digestGuard(certifiedJS),
  nonJS: checks.filter((c) => !c.exact && !/\.[cm]?jsx?$/.test(c.path)),
  exceptionalOwnership: [...new Set(exceptional)].map(owner),
};
writeFileSync(out, JSON.stringify(result, null, 2) + "\n");
console.log(
  JSON.stringify({
    readable: readable.length,
    groups: model.groups.length,
    retried: retried.length,
    exact: result.exactModelReproductions,
    first: result.firstNonReproduced?.path,
    after: result.afterDiagnosticBothOptionsCertification,
    digestEqual: result.digestGuard.equal,
  }),
);
