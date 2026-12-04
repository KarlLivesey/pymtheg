// SPDX-License-Identifier: MIT
// Compare complete warm stores by physical site and exact declaration identity.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const [scratch] = process.argv.slice(2);
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const count = (map, key, n = 1) => (map[key] = (map[key] ?? 0) + n);
const sha = (value) => createHash("sha256").update(value).digest("hex");
const pin = "ca0618973bc421cbf8a76e30d897ecf43d12029c";
const symbolsKey = (s) => {
  const { module, file, kind, identity, ordinal, range, status } = JSON.parse(
    s.body,
  );
  return [
    module,
    file,
    kind,
    identity,
    ordinal,
    range.start,
    range.end,
    status,
  ];
};

function load(mode) {
  const directory = join(scratch, mode);
  const run = json(join(directory, "run.json"));
  const project = run.repos[0];
  assert.equal(project.commit, pin);
  assert.equal(project.id, "pnpm/pnpm");
  const attempt = join(directory, project.attempt);
  const info = json(join(directory, "export.json")).repos[0];
  const out = {
    release: run.release,
    mode: run.mode,
    outcome: project.outcome,
    scored: !!info.counts,
    wallSeconds: project.wallSeconds,
    peakRssKiB: project.peakRssKiB,
    trackedSource: project.trackedSource,
    failure: project.failure && {
      stage: project.failure.stage,
      code: project.failure.code,
    },
    install: project.install && {
      status: project.install.status,
      manager: project.install.manager,
      version: project.install.version,
      reason: project.install.reason,
      exitCode: project.install.exitCode,
    },
    cold: project.cold,
    warm: project.warm,
  };
  if (project.outcome !== "finished") {
    const label = project.failure?.stage;
    if (typeof label === "string" && /^[a-z0-9-]+$/.test(label)) {
      const log = join(attempt, label + ".err");
      if (existsSync(log)) {
        const progress = [
          ...readFileSync(log, "utf8").matchAll(
            /^graph (parse|analyze|resolve|inventory|discover) (?:([a-z]+): )?(\d+)\/(\d+)/gm,
          ),
        ].at(-1);
        if (progress)
          out.lastProgress = {
            stage: progress[1],
            module: progress[2],
            done: Number(progress[3]),
            planned: Number(progress[4]),
          };
      }
    }
    if (project.index) {
      out.partialFiles = project.index.partialFileCount;
      out.failures = fileFailures(project);
    }
    return { out };
  }
  const cold = json(join(attempt, "cold.out"));
  const warm = json(join(attempt, "warm.out"));
  const totalsAgree =
    JSON.stringify(cold.counts) === JSON.stringify(warm.counts);
  out.exactWarm = {
    totalsAgree,
    captured: Object.values(project.index.fileCounts).reduce(
      (n, v) => n + v,
      0,
    ),
    unchanged: warm.sync.report.unchanged,
    exactReuse:
      totalsAgree &&
      warm.sync.report.indexed === 0 &&
      warm.sync.report.analyzed === 0 &&
      warm.sync.report.removed === 0 &&
      warm.sync.report.unchanged ===
        Object.values(project.index.fileCounts).reduce((n, v) => n + v, 0),
    cold: sync(cold),
    warm: sync(warm),
  };
  assert.equal(cold.toolchain, undefined);
  assert.equal(warm.toolchain, undefined);
  out.export = {
    counts: info.counts,
    failedFiles: info.failedFiles,
    indexErrors: info.indexErrors,
  };
  out.failures = fileFailures(project);
  out.partialFiles = project.index.partialFileCount;

  const db = new DatabaseSync(
    join(attempt, "checkout/.pymtheg/rebuildable/graph.sqlite"),
    { readOnly: true },
  );
  assert.equal(
    db.prepare("SELECT value FROM graph_meta WHERE key='schema'").get().value,
    "4",
  );
  const files = db
    .prepare("SELECT path FROM graph_files ORDER BY path")
    .all()
    .map(({ path }) => path);
  const fileRecords = db
    .prepare(
      `SELECT json_extract(body, '$.module') AS module, status,
    count(*) AS files FROM graph_files GROUP BY 1,2 ORDER BY 1,2`,
    )
    .all();
  out.fileRecords = fileRecords;
  const markers = db
    .prepare(
      `SELECT f.path, json_extract(s.body, '$.data.unitKind') AS unit,
    json_extract(s.body, '$.data.targetKind') AS targetKind,
    json_extract(s.body, '$.data.edition') AS edition,
    json_extract(s.body, '$.data.opaqueAttributes') AS opacity
    FROM graph_files f JOIN graph_symbols s ON s.file=f.path AND json_extract(s.body,'$.key')='file'
    WHERE json_extract(f.body,'$.result.data.c96PairedOrigin.compiler') = ? ORDER BY f.path`,
    )
    .all("48a229ceaefd4985c50990b14116b6d856af0985")
    .map(({ opacity, ...marker }) => ({
      ...marker,
      admitted:
        marker.unit === "crate" &&
        !(opacity && JSON.parse(opacity).includes("register_tool")),
    }));
  out.registrationRoots = {
    markers: markers.length,
    admitted: markers.filter((row) => row.admitted).length,
    underPnpm: markers.filter(
      (row) => row.admitted && row.path.startsWith("pnpm/"),
    ).length,
    additional: markers.filter(
      (row) => row.admitted && !row.path.startsWith("pnpm/"),
    ),
    withheld: markers.filter((row) => !row.admitted),
  };
  out.partialDiagnostics = db
    .prepare(
      `SELECT path, json_extract(body, '$.result.diagnostics') AS diagnostics
    FROM graph_files WHERE status='partial' ORDER BY path`,
    )
    .all()
    .map(({ path, diagnostics }) => ({
      path,
      diagnostics: JSON.parse(diagnostics ?? "[]").map(({ message }) =>
        message
          .replaceAll(attempt, "$ATTEMPT")
          .replace(
            /(?:\/home\/|\/srv\/|\/tmp\/|\/private\/)[^\s'`"]+/g,
            "[path]",
          ),
      ),
    }));

  const symbols = new Map();
  for (const row of db.prepare("SELECT id, body FROM graph_symbols").iterate())
    symbols.set(row.id, symbolsKey(row));
  const symbol = (id) => {
    if (id === null) return null;
    const key = symbols.get(id);
    assert.ok(key, "missing normalized target");
    return key;
  };
  const links = db.prepare(
    "SELECT id, source, target, kind, module, origin, resolution, body FROM graph_links WHERE file=?",
  );
  const candidates = db.prepare(
    "SELECT symbol FROM graph_candidates WHERE link=?",
  );
  const libraries =
    db.prepare(`SELECT role, ecosystem, unit, symbol, version, version_source, evidence
    FROM graph_library_targets WHERE link=? ORDER BY id`);
  function rows(file) {
    const grouped = new Map();
    for (const row of links.iterate(file)) {
      const { targetName, range, data } = JSON.parse(row.body);
      const key = JSON.stringify([
        row.module,
        row.kind,
        row.origin,
        range.start,
        range.end,
        targetName,
        symbol(row.source),
      ]);
      const checkout =
        row.resolution === "ambiguous"
          ? candidates
              .all(row.id)
              .map((c) => JSON.stringify(symbol(c.symbol)))
              .sort()
          : [];
      const library =
        row.resolution === "ambiguous" || row.resolution === "library"
          ? libraries.all(row.id).map(Object.values)
          : [];
      const targets = [symbol(row.target), checkout, library];
      const notes = [
        data?.uncertainty ?? null,
        data?.assumes ?? null,
        data?.opaqueAttributes ?? null,
      ];
      const facts = [row.resolution, targets, notes];
      const group = grouped.get(key) ?? [];
      group.push({ facts, canonical: JSON.stringify(facts) });
      grouped.set(key, group);
    }
    return grouped;
  }
  return { out, db, files, rows };
}
function fileFailures(project) {
  return project.index.failures.map(({ language, reason, count, files }) => ({
    language,
    reason,
    count,
    files,
  }));
}
function sync(body) {
  const { complete, report } = body.sync;
  return {
    complete,
    failedFiles: body.failedFiles.length,
    errors: report.errors.length,
    analysisErrors: report.analysisErrors.length,
    resolutionErrors: report.resolutionErrors.length,
    indexed: report.indexed,
    unchanged: report.unchanged,
    removed: report.removed,
    analyzed: report.analyzed,
    analysisPaths: report.analysisPaths,
    partialFiles: body.counts.partial,
  };
}

const modes = [load("bare"), load("installed")];
assert.deepEqual(modes[0].out.release, modes[1].out.release);
const complete = modes.every((mode) => mode.db);
const result = { pin, modes: modes.map((mode) => mode.out) };
if (complete) {
  const [before, after] = modes;
  const histogram = Object.create(null);
  const examples = [];
  const digests = [createHash("sha256"), createHash("sha256")];
  for (const file of [...new Set([...before.files, ...after.files])].sort()) {
    const left = before.rows(file);
    const right = after.rows(file);
    for (const site of [...new Set([...left.keys(), ...right.keys()])].sort()) {
      const module = JSON.parse(site)[0];
      const stat = (histogram[module] ??= {});
      const a = [...(left.get(site) ?? [])].sort(compare);
      const b = [...(right.get(site) ?? [])].sort(compare);
      const stableSite = sha(JSON.stringify([file, site]));
      for (const [i, rows] of [a, b].entries())
        if (rows.length)
          digests[i]
            .update(JSON.stringify([file, site, rows.map((r) => r.facts)]))
            .update("\n");
      count(stat, "sourceRows", a.length);
      count(stat, "installedRows", b.length);
      const different = [[], []];
      let j = 0,
        k = 0;
      while (j < a.length || k < b.length) {
        const order = !a[j] ? 1 : !b[k] ? -1 : compare(a[j], b[k]);
        if (order < 0) different[0].push(a[j++].facts);
        else if (order > 0) different[1].push(b[k++].facts);
        else {
          count(stat, "equalRows");
          j++;
          k++;
        }
      }
      const [source, installed] = different;
      if (!source.length && !installed.length) continue;
      if (source.length === 1 && installed.length === 1) {
        const [[from, targets], [to, next]] = [...source, ...installed];
        if (from !== to) count(stat, from + "->" + to);
        else if (JSON.stringify(targets) !== JSON.stringify(next))
          count(stat, from + "TargetOrEvidenceChanged");
        else count(stat, "notesChanged");
      } else {
        count(stat, "sourceUnpaired", source.length);
        count(stat, "installedUnpaired", installed.length);
        if (source.length && installed.length)
          count(stat, "changedMultiRowSites");
      }
      if (examples.length < 20)
        examples.push({
          file,
          site: stableSite,
          module,
          sourceOutcomes: source.map((r) => r[0]),
          installedOutcomes: installed.map((r) => r[0]),
        });
    }
  }
  result.targets = {
    normalizedSha256: digests.map((d) => d.digest("hex")),
    histogram,
    examples,
  };
}
for (const mode of modes) mode.db?.close();
console.log(JSON.stringify(result, null, 2));

function compare(a, b) {
  return a.canonical < b.canonical ? -1 : a.canonical > b.canonical ? 1 : 0;
}
