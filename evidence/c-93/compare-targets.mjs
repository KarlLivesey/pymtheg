// SPDX-License-Identifier: MIT
// Audit source-only Level 2 targets against a matching offline Arrow attempt.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  storedReasons,
  usedToolchain,
} from "../../scripts/sweep/coverage-refresh-data.mjs";
import { selectAttempt } from "../../scripts/sweep/coverage-refresh-export.mjs";
import {
  libraryModuleLinks,
  libraryModuleRow,
  storedLibraryIdentity,
} from "../../scripts/sweep/coverage-rules.mjs";

const [bare, offline] = process.argv.slice(2);
const pin = JSON.parse(
  readFileSync(new URL("../../sweep/repos-120.json", import.meta.url), "utf8"),
).find(({ id }) => id === "apache/arrow-rs");
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
function input(dir, mode) {
  const raw = read(join(dir, "results.json"));
  const report = read(join(dir, "coverage.json"));
  assert.equal(report.mode, mode);
  assert.equal(raw.mode, mode);
  assert.deepEqual(report.release, raw.release);
  assert.equal(report.repos.length, 1);
  assert.equal(raw.repos.length, 1);
  const [repo] = report.repos;
  const [receipt] = raw.repos;
  for (const outcome of [repo, receipt]) {
    assert.equal(outcome.id, pin.id);
    assert.equal(outcome.commit, pin.commit);
    assert.equal(outcome.outcome, "finished");
  }
  const checkout = join(selectAttempt(dir, receipt), "checkout");
  return {
    repo,
    release: report.release,
    store: join(checkout, ".pymtheg/rebuildable/graph.sqlite"),
  };
}
const source = input(bare, "source-only (default)");
const toolchain = input(offline, "rust-toolchain");
assert.deepEqual(toolchain.release, source.release);
assert.ok(usedToolchain(toolchain.repo));

const prior = new Map();
function scan({ repo, store }, visit) {
  const db = new DatabaseSync(store, { readOnly: true });
  let definite = 0;
  try {
    const rows = db
      .prepare(
        `
      SELECT l.file, l.kind, l.resolution, l.body, s.file AS targetFile, s.kind AS targetKind,
             json_extract(s.body, '$.key') AS targetKey, t.ecosystem, t.unit, t.symbol, t.evidence
      FROM graph_links l LEFT JOIN graph_symbols s ON l.target=s.id
      LEFT JOIN graph_library_targets t ON t.link=l.id AND t.role='target'
      WHERE l.module='rust' AND l.resolution IN ('resolved', 'library')
    `,
      )
      .iterate();
    for (const row of rows) {
      const { range, sourceKey, targetName, data = {} } = JSON.parse(row.body);
      let target;
      if (row.resolution === "resolved") {
        assert.ok(row.targetFile && row.targetKey, row.file);
        target = ["checkout", row.targetFile, row.targetKind, row.targetKey];
      } else if (
        storedLibraryIdentity({
          file: row.file,
          resolution: row.resolution,
          library: row,
        }).level === 2 ||
        libraryModuleRow([
          "rust",
          row.kind,
          row.resolution,
          storedReasons(data),
        ])
      ) {
        target = ["library", row.ecosystem, row.unit, row.symbol];
      }
      if (!target) continue;
      visit(
        JSON.stringify([
          row.file,
          row.kind,
          range.start,
          range.end,
          sourceKey,
          targetName,
          target,
        ]),
      );
      definite++;
    }
  } finally {
    db.close();
  }
  assert.equal(
    definite,
    repo.counts.rust.level2 + libraryModuleLinks([repo], "rust"),
  );
  return { links: repo.counts.rust.links, definite };
}

const sourceCounts = scan(source, (identity) =>
  prior.set(identity, (prior.get(identity) ?? 0) + 1),
);
const offlineCounts = scan(toolchain, (identity) => {
  const count = prior.get(identity);
  if (count === 1) prior.delete(identity);
  else if (count) prior.set(identity, count - 1);
});
const previousTargetsNotPreserved = [...prior.values()].reduce(
  (sum, count) => sum + count,
  0,
);
console.log(
  JSON.stringify(
    {
      build: source.release.sha256,
      source: sourceCounts,
      offline: offlineCounts,
      previousTargetsNotPreserved,
      examples: [...prior.keys()].slice(0, 8).map((key) => JSON.parse(key)),
    },
    null,
    2,
  ),
);
