// Bounded stored-evidence audit. No project reconstruction or source writes.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
const [graph, censusPath, out] = process.argv.slice(2);
const hash = (x) => createHash("sha256").update(x).digest("hex");
const census = JSON.parse(readFileSync(censusPath));
const db = new DatabaseSync(graph, { readOnly: true });
const markers = new Set(
  db
    .prepare("select path from graph_parse_failures")
    .all()
    .map((x) => x.path),
);
const rows = db
  .prepare(
    `select path,json_extract(body,'$.hash') hash,json_extract(body,'$.version') version,json_extract(body,'$.result.status') status,json_extract(body,'$.result.failureKind') kind,json_extract(body,'$.result.diagnostics') diagnostics,json_extract(body,'$.result.data') data,json_extract(body,'$.text') text from graph_files where json_extract(body,'$.module')='typescript' order by path`,
  )
  .all()
  .map((f) => ({
    ...f,
    data: JSON.parse(f.data ?? "null"),
    diagnostics: JSON.parse(f.diagnostics),
  }));
const failures = rows.filter((f) => f.status === "failed");
const unreadable = failures.filter(
  (f) => hash(Buffer.from(f.text, "utf8")) !== f.hash,
);
assert.equal(unreadable.length, 4);
const unreadablePaths = new Set(unreadable.map((f) => f.path));
const readable = rows.filter((f) => !unreadablePaths.has(f.path));
const retried = readable.filter(
  (f) => f.status === "failed" && !markers.has(f.path),
);
const shape = (f) => ({
  path: f.path,
  kind: f.kind ?? "unclassified",
  hash: f.hash,
  diagnostics: f.diagnostics,
  invalid: f.data?.invalid === true,
  analyzer: f.data?.analyzer ?? null,
  loadedBy: f.data?.loadedBy ?? null,
  resultDataKeys: Object.keys(f.data ?? {}).sort(),
});
const count = (xs, key) =>
  Object.fromEntries([...Map.groupBy(xs, key)].map(([k, v]) => [k, v.length]));
const digest = (xs) =>
  hash(JSON.stringify(xs.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
const notBoth = new Set(census.js.nonReproduced.map((x) => x.path));
const both = new Set(
  retried
    .filter(
      (f) =>
        !f.kind &&
        f.data?.invalid === true &&
        /\.[cm]?jsx?$/.test(f.path) &&
        !notBoth.has(f.path),
    )
    .map((f) => f.path),
);
const notFalse = new Set(
  census.js.nonReproduced.filter((x) => !x.checks[0].equal).map((x) => x.path),
);
const underFalse = new Set(
  retried
    .filter(
      (f) =>
        !f.kind &&
        f.data?.invalid === true &&
        /\.[cm]?jsx?$/.test(f.path) &&
        !notFalse.has(f.path),
    )
    .map((f) => f.path),
);
const guard = (certified) => {
  const changed = new Set(
    retried.filter((f) => !certified.has(f.path)).map((f) => f.path),
  );
  const kept = readable.filter((f) => !changed.has(f.path));
  const recorded = kept[0]?.data?.failedFilesDigest;
  const expected = digest(
    readable
      .filter((f) => changed.has(f.path) || f.data?.invalid === true)
      .map((f) => [f.path, f.hash]),
  );
  return {
    changed: changed.size,
    recorded,
    expected,
    equal: recorded === expected,
    keptMetadataConsistent: kept.every(
      (f) =>
        f.data?.analyzer === f.version &&
        f.data?.failedFilesDigest === recorded,
    ),
    firstRemaining: retried
      .filter((f) => changed.has(f.path))
      .slice(0, 3)
      .map(shape),
  };
};
const contexts = db
  .prepare("select body from graph_contexts order by path")
  .all()
  .map((x) => JSON.parse(x.body));
const configs = contexts
  .filter((c) => /(?:^|\/)(?:tsconfig|jsconfig).*\.json$/.test(c.path))
  .map((c) => {
    try {
      const j = JSON.parse(c.text);
      return {
        path: c.path,
        hash: c.hash,
        compilerOptions: j.compilerOptions ?? null,
        extends: j.extends ?? null,
      };
    } catch {
      return { path: c.path, hash: c.hash, jsonOnlyParseable: false };
    }
  });
const compiler = failures.filter((f) =>
  f.diagnostics.some((d) =>
    d.message.startsWith("The TypeScript compiler failed"),
  ),
);
const output = {
  typescriptFiles: rows.length,
  failures: failures.length,
  kinds: count(failures, (f) => f.kind ?? "unclassified"),
  storedMarkers: markers.size,
  encodingCaptures: unreadable.map(shape),
  afterC85ReadableRetried: retried.length,
  firstRetried: shape(retried[0]),
  firstCompiler: compiler.slice(0, 3).map(shape),
  compilerFailures: compiler.map(shape),
  afterBothOptionLocalCertification: guard(both),
  afterFalseOptionLocalCertification: guard(underFalse),
  currentGuard: guard(new Set()),
  contexts: { count: contexts.length, configs },
  loadedByCounts: count(retried, (f) =>
    JSON.stringify(f.data?.loadedBy ?? null),
  ),
  retriedCannotEqualMinimalFailedResult: retried.filter(
    (f) =>
      f.data ||
      f.kind ||
      f.diagnostics.length !== 1 ||
      Object.keys(f.diagnostics[0] ?? {}).some((k) => k !== "message"),
  ).length,
};
writeFileSync(out, JSON.stringify(output, null, 2) + "\n");
console.log(
  JSON.stringify({
    files: rows.length,
    retied: retried.length,
    first: output.firstRetried,
    guards: [
      output.currentGuard.equal,
      output.afterBothOptionLocalCertification.equal,
      output.afterFalseOptionLocalCertification.equal,
    ],
  }),
);
