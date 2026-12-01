// Publish bounded corpus-relative evidence; never raw receipt paths.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
const root = process.argv[2],
  out = process.argv[3];
const read = (p) => JSON.parse(readFileSync(join(root, p)));
const provenance = {
  nushell: {
    id: "nushell/nushell",
    pin: "5e19fc357da07eb56dfe4d9ee6b361d62b24d19d",
    build: "21baf871bf40157ab5031aa62e6f934fef254151",
    releaseSha256:
      "83d5fcaf5b0926946f96d94e4f6c409a70db6b82f8eaa0583adc0362cc310509",
  },
  ripgrep: {
    id: "BurntSushi/ripgrep",
    pin: "178cc027e283fd965cb72d0a7395b219eada170c",
    build: "f75caca8990e76aaca7e4ead392cbd616c784290",
    implementation: "5400d54ae3c6e99c96ba62654cff34dba99155d4",
  },
  jj: {
    id: "jj-vcs/jj",
    pin: "52ecf893e3f1a71b515ad50e4d8276a454357241",
    build: "b3a8909fc03e791ea43e804732f6e8d8b4dcc296",
    releaseSha256:
      "f6983f38325d474fd96f626d3b2c9c493a06aa35bc9d0468a8b366289b8d87ea",
  },
};
const totals = {};
for (const name of ["nushell", "ripgrep", "jj"]) {
  const audit = read(name + "-audit.json"),
    classified = read(name + "-classified.json");
  const db = new DatabaseSync(
    join(root, name, "checkout/.pymtheg/rebuildable/graph.sqlite"),
    { readOnly: true },
  );
  const snapshot = createHash("sha256");
  for (const table of ["graph_files", "graph_contexts"])
    for (const { path, body } of db
      .prepare("SELECT path,body FROM " + table + " ORDER BY path")
      .iterate()) {
      const row = JSON.parse(body);
      snapshot.update(
        table +
          "\0" +
          path +
          "\0" +
          (row.status ?? row.result?.status) +
          "\0" +
          row.text +
          "\0",
      );
    }
  const failed = db
    .prepare(
      "SELECT path,json_extract(body,'$.result.diagnostics') diagnostics FROM graph_files WHERE status='failed' ORDER BY path",
    )
    .all()
    .map((r) => ({ path: r.path, diagnostics: JSON.parse(r.diagnostics) }));
  db.close();
  const rows = read(name + "-audit.rows.json");
  assert.ok(
    rows.every(
      (r) =>
        r.published.uncertainty.split(";")[0].trim() ===
        "receiver-type-unverified",
    ),
  );
  assert.ok(
    rows
      .filter((r) => r.join === "answer" || r.join === "library")
      .every(
        (r) =>
          r.published.outcome.includes("withheld:opaque-expansion") &&
          r.analyzedOffer.outcome === r.published.outcome,
      ),
  );
  const result = {
    ...provenance[name],
    routeState: "used",
    ...Object.fromEntries(
      Object.entries(audit).filter(([k]) => k !== "examples"),
    ),
    sourceSnapshotSha256: snapshot.digest("hex"),
    failedFiles: failed,
    categories: classified.categories,
    gates: classified.gates,
    spanAccounting: {
      absentNameSite: audit.joinCounts["none:no-name-site"] ?? 0,
      absentOccurrence: audit.joinCounts["none:no-occurrence-at-site"] ?? 0,
      unindexedFile: audit.joinCounts["none:file-not-indexed"] ?? 0,
      ambiguousSymbols: audit.joinCounts["none:several-symbols-at-site"] ?? 0,
      definitionCollision: audit.joinCounts["filter:collision"] ?? 0,
    },
    examples: Object.fromEntries(
      Object.entries(classified.examples).map(([k, v]) => [k, v.slice(0, 3)]),
    ),
  };
  const text = JSON.stringify(result, null, 2);
  assert.ok(
    !/\/(home|srv|tmp)\//.test(text),
    "public evidence contains a machine path",
  );
  writeFileSync(join(out, name + ".json"), text + "\n");
  totals[name] = {
    firstReceiverBlocked: rows.length,
    categories: classified.categories,
    unobscuredSlice:
      classified.gates["inherent-slice-owner | no-opaque-or-conditional-set"] ??
      0,
  };
}
const controls = read("v2/controls/controls-results.json"),
  proof = read("v2/proof.json");
writeFileSync(
  join(out, "controls-results.json"),
  JSON.stringify(controls, null, 2) + "\n",
);
writeFileSync(join(out, "proof.json"), JSON.stringify(proof, null, 2) + "\n");
writeFileSync(
  join(out, "summary.json"),
  JSON.stringify(
    {
      auditBase: "e9747455",
      joinSourceBlob: "781bdfe56c5ffbdb5730f54a4abfffe5e1b8791b",
      productionChanges: false,
      totals,
    },
    null,
    2,
  ) + "\n",
);
console.log(JSON.stringify(totals));
