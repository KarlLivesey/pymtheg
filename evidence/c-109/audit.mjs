// SPDX-License-Identifier: MIT
// Audit the C-109 Mountpoint sweep pair written by run-mountpoint.sh
// (adapted from evidence/c-103/audit.mjs).
//
// node audit.mjs <runs> <baseline-unhydrated-source.sqlite> [cache-folder]
//
// Checks both runs finished on the pin with one build, that the source-only
// and trusted stores captured the same files, contexts, symbols and link
// sites as the retained unhydrated source-only baseline, that every
// source-only definite target survives in the trusted store, and that the
// trusted SCIP cache matches its receipt, that the route reported the same
// verified Git links cold and warm, and that a declared native change made
// the next index stale. Prints aggregate counts and Git-link facts only.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { selectAttempt } from "../../scripts/sweep/coverage-refresh-export.mjs";
import {
  libraryModuleLinks,
  libraryModuleRow,
  storedLibraryIdentity,
} from "../../scripts/sweep/coverage-rules.mjs";
import {
  storedReasons,
  usedToolchain,
} from "../../scripts/sweep/coverage-refresh-data.mjs";

const [runs, baseline, cacheDir] = process.argv.slice(2);
const pin = "64a54c55b9db9fcd5b69910920e07e30cacaab87";
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
function input(mode, label) {
  const dir = join(runs, mode);
  const raw = read(join(dir, "results.json"));
  const report = read(join(dir, "coverage.json"));
  assert.equal(report.mode, label);
  assert.deepEqual(report.release, raw.release);
  const [repo] = report.repos;
  const [receipt] = raw.repos;
  assert.equal(report.repos.length, 1);
  for (const outcome of [repo, receipt]) {
    assert.equal(outcome.id, "awslabs/mountpoint-s3");
    assert.equal(outcome.commit, pin);
    assert.equal(outcome.outcome, "finished");
  }
  const attempt = selectAttempt(dir, receipt);
  return {
    dir,
    repo,
    receipt,
    release: report.release,
    attempt,
    store: join(attempt, "checkout/.pymtheg/rebuildable/graph.sqlite"),
  };
}
const source = input("source", "source-only (default)");
const offline = input("offline", "rust-toolchain");
assert.deepEqual(offline.release, source.release);
assert.ok(usedToolchain(offline.repo));

// The capture, without project identifiers.
function capture(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const digest = (sql) => {
      const hash = createHash("sha256");
      let rows = 0;
      for (const row of db.prepare(sql).iterate()) {
        hash.update(JSON.stringify(row)).update("\n");
        rows++;
      }
      return { rows, sha256: hash.digest("hex") };
    };
    return {
      files: digest(
        "SELECT path, json_extract(body, '$.hash') AS hash FROM graph_files ORDER BY path",
      ),
      contexts: digest(
        "SELECT path, json_extract(body, '$.text') AS text, json_extract(body, '$.status') AS status FROM graph_contexts ORDER BY path",
      ),
      symbols: digest(
        "SELECT file, name, kind, json_extract(body, '$.key') AS key, json_extract(body, '$.range') AS r FROM graph_symbols ORDER BY file, key, name",
      ),
      sites: digest(
        "SELECT file, kind, module, json_extract(body, '$.targetName') AS name, json_extract(body, '$.range') AS r FROM graph_links ORDER BY file, r, kind, name, module",
      ),
      sourceOutcomes: digest(
        "SELECT file, kind, module, json_extract(body, '$.targetName') AS name, json_extract(body, '$.range') AS r, resolution FROM graph_links ORDER BY file, r, kind, name, module, resolution",
      ),
    };
  } finally {
    db.close();
  }
}
const base = capture(baseline);
const bare = capture(source.store);
const trusted = capture(offline.store);
for (const table of ["files", "contexts", "symbols", "sites"]) {
  assert.deepEqual(bare[table], base[table], `source-only ${table}`);
  assert.deepEqual(trusted[table], base[table], `trusted ${table}`);
}
// The source-only run decides every link as the unhydrated baseline did.
assert.deepEqual(bare.sourceOutcomes, base.sourceOutcomes);

// Every source-only definite target is kept by the trusted run (C-93 rule).
function scan({ repo, store }, visit) {
  const db = new DatabaseSync(store, { readOnly: true });
  let definite = 0;
  try {
    for (const row of db
      .prepare(
        `SELECT l.file, l.kind, l.resolution, l.body, s.file AS targetFile,
          s.kind AS targetKind, json_extract(s.body, '$.key') AS targetKey,
          t.ecosystem, t.unit, t.symbol, t.evidence
        FROM graph_links l LEFT JOIN graph_symbols s ON l.target = s.id
        LEFT JOIN graph_library_targets t ON t.link = l.id AND t.role = 'target'
        WHERE l.module = 'rust' AND l.resolution IN ('resolved', 'library')`,
      )
      .iterate()) {
      const { range, sourceKey, targetName, data = {} } = JSON.parse(row.body);
      let target;
      if (row.resolution === "resolved")
        target = ["checkout", row.targetFile, row.targetKind, row.targetKey];
      else if (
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
      )
        target = ["library", row.ecosystem, row.unit, row.symbol];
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
  return definite;
}
const prior = new Map();
const sourceDefinite = scan(source, (id) =>
  prior.set(id, (prior.get(id) ?? 0) + 1),
);
const offlineDefinite = scan(offline, (id) => {
  const count = prior.get(id);
  if (count === 1) prior.delete(id);
  else if (count) prior.set(id, count - 1);
});
const notPreserved = [...prior.values()].reduce((a, b) => a + b, 0);

// The trusted SCIP cache and its receipt, from the run's own cache folder.
const scips = [];
const walk = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path);
    else if (entry.name.endsWith(".scip")) scips.push(path);
  }
};
// run-mountpoint.sh gives each mode its own Pymtheg cache folder.
walk(cacheDir ?? join(offline.dir, "cache"));
assert.equal(scips.length, 1, "one cached SCIP index");
const bytes = readFileSync(scips[0]);
const scipSha256 = createHash("sha256").update(bytes).digest("hex");
const scipReceipt = read(scips[0].replace(/\.scip$/, ".json"));
assert.equal(scipReceipt.scipHash, scipSha256);

// The route's own answers, from each phase's CLI response.
const route = ({ attempt }, phase) => {
  const body = JSON.parse(readFileSync(join(attempt, `${phase}.out`), "utf8"));
  const rust = body.toolchain.rust;
  return {
    state: rust.state,
    cached: rust.cached,
    key: rust.key,
    gitlinks: rust.inputs?.gitlinks?.length ?? 0,
    inputs: rust.inputs,
  };
};
const coldRoute = route(offline, "cold");
const warmRoute = route(offline, "warm");
assert.equal(coldRoute.state, "used");
assert.equal(warmRoute.state, "used");
assert.equal(warmRoute.cached, true);
assert.equal(warmRoute.key, coldRoute.key);
assert.deepEqual(warmRoute.inputs, coldRoute.inputs);
assert.equal(coldRoute.gitlinks, 12);
assert.equal(offline.receipt.warmToolchainCached, true);
assert.equal(offline.receipt.warmToolchainSameKey, true);
// The declared native change, and its restoration.
const after = (name) =>
  read(join(offline.dir, `${name}.json`)).toolchain.rust;
const changed = after("native-changed");
const restored = after("native-restored");
assert.equal(changed.state, "stale");
assert.equal(restored.state, "used");
assert.equal(restored.cached, true);
assert.equal(restored.key, coldRoute.key);
const counts = ({ repo }) => ({
  links: repo.counts.rust.links,
  level2: repo.counts.rust.level2,
  seen: repo.counts.rust.seen ?? 0,
  assumed: repo.counts.rust.assumed,
});
const phase = (receipt) => ({
  cold: {
    status: receipt.cold.status,
    wallSeconds: receipt.cold.wallSeconds,
    peakRssKiB: receipt.cold.peakRssKiB,
  },
  warm: {
    status: receipt.warm.status,
    wallSeconds: receipt.warm.wallSeconds,
    peakRssKiB: receipt.warm.peakRssKiB,
    unchanged: receipt.warm.unchanged,
  },
});
console.log(
  JSON.stringify(
    {
      pin,
      release: source.release,
      capture: {
        files: base.files.rows,
        contexts: base.contexts.rows,
        symbols: base.symbols.rows,
        linkSites: base.sites.rows,
        identicalToUnhydratedBaseline: true,
        sourceOnlyOutcomesIdentical: true,
      },
      sourceOnly: { ...counts(source), ...phase(source.receipt) },
      offline: {
        ...counts(offline),
        ...phase(offline.receipt),
        coldRoute: { ...coldRoute, inputs: undefined },
        warmRoute: { ...warmRoute, inputs: undefined },
        gitlinks: coldRoute.inputs.gitlinks,
        native: {
          digest: coldRoute.inputs.native,
          pkgConfig: coldRoute.inputs.pkgConfig,
          changedState: changed.state,
          changedReason: changed.reason,
          restored: { state: restored.state, cached: restored.cached, sameKey: true },
        },
        toolchain: {
          state: offline.receipt.toolchain.state,
          warmState: offline.receipt.warmToolchainState,
          upgradedLinks: offline.receipt.toolchain.upgradedLinks,
          confirmedLinks: offline.receipt.toolchain.confirmedLinks,
          disagreements: offline.receipt.toolchain.disagreements,
          withheld: offline.receipt.toolchain.withheld,
          libraryAnswers: offline.receipt.toolchain.libraryAnswers,
        },
      },
      targetAudit: {
        sourceDefinite,
        offlineDefinite,
        previousTargetsNotPreserved: notPreserved,
      },
      scip: {
        bytes: statSync(scips[0]).size,
        sha256: scipSha256,
        matchesCacheReceipt: true,
        partial: scipReceipt.partial,
      },
    },
    null,
    2,
  ),
);
