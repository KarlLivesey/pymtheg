// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const source =
  "machine Sample { state n: Nat in 0..2 = 0; event advance when n < 2 { n = n + 1; } invariant once = n <= 1; }";
async function fixture(run) {
  const dir = await mkdtemp(join(tmpdir(), "pym-session-"));
  try {
    const file = join(dir, "model.pym");
    await writeFile(file, source);
    return await run(file, dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
function invoke(file, extra = [], format = "json") {
  const p = spawnSync(
    process.execPath,
    [
      "dist/cli/main.js",
      "simulate",
      file,
      "--entry",
      "Sample",
      "--timeout",
      "120s",
      "--format",
      format,
      ...extra,
    ],
    { encoding: "utf8" },
  );
  return { code: p.status, r: JSON.parse(p.stdout), err: p.stderr };
}
test("simulation writes one JSON report to stdout", async () =>
  await fixture(async (file) => {
    const x = invoke(file);
    const shared = invoke(file, [], "portable");
    assert.equal(shared.code, x.code);
    assert.equal(shared.r.sourcePaths, "relative");
    assert.equal(shared.r.containsSource, false);
    assert.equal(shared.r.report.snapshot.files[0].file, "model.pym");
    assert.equal(shared.r.report.snapshot.files[0].text, "");
    assert.equal(shared.r.report.snapshot.id, x.r.snapshot.id);
    assert.equal(x.code, 1, x.err);
    assert.equal(
      x.r.results.find((r) => r.propertyId.endsWith("/invariant/once")).method,
      "simulation",
    );
  }));
test("source edit during checking does not remap old evidence to the new snapshot", async () =>
  await fixture(async (file) => {
    const { analyseFile } = await import("../dist/analysis/index.js");
    const { runBackend } = await import("../dist/backends/adapter.js");
    const { staleSourcesAsync } = await import("../dist/language/project.js");
    const { ir } = analyseFile(file);
    let edited = false;
    const records = await runBackend(
      ir,
      {
        entry: "Sample",
        method: "exhaustive",
        seed: "42",
        maxSteps: 6,
        maxSamples: 10,
        timeoutMs: 120000,
        scopeFile: null,
      },
      new AbortController().signal,
      {
        onReady: () => {
          appendFileSync(file, "\n// edited while checking");
          edited = true;
        },
      },
    );
    assert.equal(edited, true);
    assert.ok(records.every((r) => r.scope.snapshotHash === ir.snapshot.id));
    assert.deepEqual(
      await staleSourcesAsync(
        ir.snapshot.sources,
        new AbortController().signal,
      ),
      [file],
    );
  }));
test("publication error preserves available findings and valid JSON stdout", async () =>
  await fixture(async (file, dir) => {
    const x = invoke(file, ["--out", join(dir, "missing", "report.json")]);
    assert.equal(x.code, 3);
    assert.ok(x.r.diagnostics.some((x) => x.code === "PUBLISH"));
    assert.ok(x.r.results.some((x) => x.analysisKind === "behaviour"));
    // Once the JSON report is written to --out, it is not printed again.
    const out = join(dir, "report.json");
    const written = spawnSync(
      process.execPath,
      ["dist/cli/main.js", "check", file, "--format", "json", "--out", out],
      { encoding: "utf8" },
    );
    assert.equal(written.stdout, "");
    assert.equal(
      JSON.parse(await readFile(out, "utf8")).session.requested,
      "check",
    );
  }));
