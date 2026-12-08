// SPDX-License-Identifier: MIT
// Importing design folders with `pymtheg import-architecture`.
import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import {
  closeArchitectureStore,
  openArchitectureStore,
  readStoreDocument,
  readStoreIndex,
  writeStoreCodeLink,
} from "../dist/architecture/store.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import * as studioService from "../dist/studio/service.js";
import { importArchitectureFolder } from "../dist/studio/import-source.js";

const signal = new AbortController().signal;
const planPath = "architecture/plan.json";
async function inRoot(run) {
  const root = await mkdtemp(join(tmpdir(), "pym-import-studio-")),
    open = [];
  try {
    await run(root, (path = root) => {
      const app = studioService.createStudioService(path);
      open.push(app);
      return app;
    });
  } finally {
    for (const app of open) await studioService.close(app);
    await rm(root, { recursive: true, force: true });
  }
}
const textOf = async (app, revision, path) =>
  (await studioService.architectureDocument(app, revision, path)).text;
const head = async (app) =>
  (await studioService.architectureOverview(app)).index;
const cli = (...args) => {
  const result = spawnSync(
    process.execPath,
    [resolve("dist/cli/main.js"), "import-architecture", ...args],
    { encoding: "utf8" },
  );
  assert.ifError(result.error);
  return { ...result, json: () => JSON.parse(result.stdout) };
};

test("CLI imports keep separate sources apart and follow a moved source by its ID", () =>
  inRoot(async (root, app) => {
    const into = join(root, "workspace");
    for (const path of ["requirements", "decisions", "workspace"])
      await mkdir(join(root, path));
    await writeFile(join(root, "requirements", "req.md"), "# Requirements");
    await writeFile(join(root, "decisions", "adr.md"), "# Decisions");
    let first;
    for (const name of ["requirements", "decisions", "requirements"]) {
      const label = first ? [] : ["--source-name", "Service design"];
      const r = cli(join(root, name), "--into", into, "--name", name, ...label);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.equal(r.json().committed, true);
      assert.deepEqual(r.json().newlyBrokenAuthoredLinks, []);
      first ??= r.json();
    }
    // A committed import writes the shared design text before it answers.
    assert.equal(
      await readFile(join(into, ".pymtheg/design/documents/adr.md"), "utf8"),
      "# Decisions",
    );
    // A scoped import leaves out excluded files, and a refresh without
    // patterns keeps the source's scope.
    const scoped = join(root, "scoped");
    await mkdir(join(scoped, "generated"), { recursive: true });
    await writeFile(join(scoped, "keep.md"), "# Keep");
    await writeFile(join(scoped, "generated", "export.md"), "# Generated");
    const excluded = cli(scoped, "--into", into, "--exclude", "generated/**");
    assert.equal(excluded.status, 0, excluded.stdout + excluded.stderr);
    await writeFile(join(scoped, "generated", "more.md"), "# Generated");
    await writeFile(join(scoped, "also.md"), "# Also");
    assert.equal(cli(scoped, "--into", into).status, 0);
    const paths = (await head(app(into))).documents.map((d) => d.path);
    assert.ok(paths.includes("keep.md") && paths.includes("also.md"), paths);
    assert.ok(!paths.some((p) => p.includes("generated")), paths);
    const sourceId = first.changes.sources[0].id,
      original = join(root, "requirements"),
      moved = join(root, "moved");
    const unchanged = cli(original, "--into", into).json();
    assert.deepEqual([unchanged.unchanged, unchanged.committed], [true, false]);
    assert.notEqual(
      cli(original, "--into", into, "--name", "Explicit checkpoint").json()
        .revision,
      unchanged.revision,
      "an explicit name records a new version",
    );
    await rename(original, moved);
    const ambiguous = cli(moved, "--into", into);
    assert.equal(ambiguous.status, 3);
    assert.match(ambiguous.stderr, /may have moved/);
    assert.match(ambiguous.stderr, /--source-id/);
    await writeFile(join(moved, "req.md"), "Changed after move");
    const refreshed = cli(moved, "--into", into, "--source-id", sourceId);
    assert.equal(refreshed.status, 0, refreshed.stderr);
    assert.equal(
      refreshed.json().changes.sources.find((s) => s.id === sourceId).label,
      "Service design",
    );
    // The design text is committed to Git, so a folder outside the project
    // is recorded with no path: once moved, it is named by its ID each time.
    assert.match(cli(moved, "--into", into).stderr, /may have moved/);
    assert.equal(
      cli(moved, "--into", into, "--source-id", sourceId).json().revision,
      refreshed.json().revision,
    );
    const store = await openArchitectureStore(into, { readOnly: true });
    try {
      const index = readStoreIndex(store);
      assert.equal(
        readStoreDocument(store, index.id, "req.md").text,
        "Changed after move",
      );
      // No stored document (and so no committed design file) names the
      // machine path of an imported folder.
      for (const { path } of index.documents)
        assert.ok(
          !readStoreDocument(store, index.id, path).text.includes(root),
          path,
        );
    } finally {
      closeArchitectureStore(store);
    }
    // A refresh committed to the store without writing the shared design
    // files (stopped between the two) is reported with both revisions, and
    // the next import publishes the store's revision to the files.
    await writeFile(join(moved, "added.md"), "# Added");
    const direct = await openArchitectureStore(into);
    try {
      await importArchitectureFolder(into, direct, moved, { sourceId }, signal);
    } finally {
      closeArchitectureStore(direct);
    }
    const behind = cli(
      moved,
      "--into",
      into,
      "--source-id",
      sourceId,
      "--preview",
    ).json().designFiles;
    assert.equal(behind?.filesRevision, refreshed.json().revision);
    assert.notEqual(behind.storeRevision, behind.filesRevision);
    // A bundle's preview reports the same pair.
    const bundle = join(root, "behind.json");
    const exporter = app(into);
    await writeFile(
      bundle,
      JSON.stringify(
        await studioService.exportArchitecture(
          exporter,
          (await head(exporter)).id,
        ),
      ),
    );
    assert.deepEqual(
      cli(bundle, "--into", into, "--preview").json().designFiles,
      behind,
    );
    const published = cli(moved, "--into", into, "--source-id", sourceId);
    assert.equal(published.json().designFiles, undefined);
    assert.equal(
      await readFile(join(into, ".pymtheg/design/documents/added.md"), "utf8"),
      "# Added",
    );
    // A design exported from Studio imports as the design it holds.
    const exported = join(root, "design.json");
    const source = app(into);
    await writeFile(
      exported,
      JSON.stringify(
        await studioService.exportArchitecture(source, (await head(source)).id),
      ),
    );
    const copy = join(root, "copy");
    await mkdir(copy);
    const restored = cli(exported, "--into", copy);
    assert.equal(restored.status, 0, restored.stderr);
    const target = app(copy);
    assert.equal(
      await textOf(target, (await head(target)).id, "req.md"),
      "Changed after move",
    );
    // An imported catalogue's call edges against the signatures they call:
    // exit 1 on a disagreement, 2 when only unresolved remain, 0 when every
    // argument agrees.
    const catalogue = join(root, "catalogue");
    await mkdir(catalogue);
    const contracts = async (args, edges, ...flags) => {
      await writeFile(
        join(catalogue, "api.json"),
        JSON.stringify({
          functions: [
            { id: "api.run", name: "run", owner: "api", args, edges },
            {
              id: "api.count",
              name: "count",
              owner: "api",
              args: { n: "Nat" },
            },
          ],
          types: {},
        }),
      );
      assert.equal(cli(catalogue, "--into", copy).status, 0);
      return spawnSync(
        process.execPath,
        [
          resolve("dist/cli/main.js"),
          "architecture",
          "contracts",
          "--root",
          copy,
          ...flags,
        ],
        { encoding: "utf8" },
      );
    };
    // A design with no catalogue has nothing to check: not a pass.
    const none = spawnSync(
      process.execPath,
      [
        resolve("dist/cli/main.js"),
        "architecture",
        "contracts",
        "--root",
        copy,
        "--json",
      ],
      { encoding: "utf8" },
    );
    assert.deepEqual(
      [none.status, JSON.parse(none.stdout).error.message],
      [
        3,
        "This design has no imported catalogue function with call edges to check",
      ],
    );
    const disagrees = await contracts(
      { label: "String" },
      [{ callee: "api.count", bindings: { n: "label" } }],
      "--json",
    );
    const report = JSON.parse(disagrees.stdout);
    assert.deepEqual(
      [disagrees.status, report.counts, report.functions[0].rows[0].reasons],
      [
        1,
        { agrees: 0, disagrees: 1, unresolved: 0 },
        ["T002: Expected Nat, got String"],
      ],
    );
    const unbound = await contracts({ label: "String" }, [
      { callee: "api.count" },
    ]);
    assert.equal(unbound.status, 2, unbound.stdout + unbound.stderr);
    assert.match(unbound.stdout, /n: unresolved: n: no binding/);
    const agrees = await contracts({ n: "Nat" }, [
      { callee: "api.count", bindings: { n: "n" } },
    ]);
    assert.equal(agrees.status, 0, agrees.stdout + agrees.stderr);
    assert.match(
      agrees.stdout,
      /1 arguments agree \(--json lists every row\), 0 disagree, 0 unresolved/,
    );
  }));

test("CLI refresh keeps native plans and needs consent to break their links", () =>
  inRoot(async (root, studio) => {
    const source = join(root, "source"),
      workspace = join(root, "workspace");
    await mkdir(source);
    await mkdir(workspace);
    await writeFile(
      join(source, "old.md"),
      "## R01 Stable requirement\nKeep work.",
    );
    await writeFile(join(source, "api.md"), "v1");
    // An imported planning record that a code link will use.
    const requirements = (items) =>
      writeFile(
        join(source, "requirements.json"),
        JSON.stringify({ schema: "pymtheg.plan/v1", items }, null, 2),
      );
    const r9 = { ...newPlanItem("R9"), title: "Linked import", owner: "team" };
    await requirements([r9]);
    assert.equal(cli(source, "--into", workspace, "--name", "First").status, 0);
    const app = studio(workspace),
      index = await head(app);
    await studioService.savePlanItem(
      app,
      index.id,
      {
        ...newPlanItem("D1"),
        title: "Keep this link",
        owner: "team",
        kind: "decision",
        links: [
          {
            kind: "depends-on",
            target: index.entities.find((e) => e.kind === "heading").id,
          },
        ],
      },
      "Plan",
      signal,
    );
    await studioService.close(app);
    const linked = await openArchitectureStore(workspace);
    await writeStoreCodeLink(linked, "r9-link", { record: "plan:R9" });
    closeArchitectureStore(linked);
    await requirements([]);
    await rm(join(source, "old.md"));
    await writeFile(join(source, "api.md"), "v2");
    const preview = cli(source, "--into", workspace, "--preview");
    assert.equal(preview.status, 2, preview.stdout + preview.stderr);
    assert.equal(
      preview.json().newlyBrokenAuthoredLinks[0].name,
      "Keep this link",
    );
    // The preview warns, and the save refuses, while R9 still has a link.
    assert.ok(
      preview.json().warnings.some((w) => /R9 \(a code link\)/.test(w)),
    );
    const inUse = cli(
      source,
      "--into",
      workspace,
      "--name",
      "Drops a linked record",
      "--allow-broken-links",
    );
    assert.notEqual(inUse.status, 0);
    assert.match(inUse.stdout + inUse.stderr, /R9 \(a code link\)/);
    await requirements([r9]);
    const refused = cli(source, "--into", workspace, "--name", "Unreviewed");
    assert.deepEqual([refused.status, refused.json().committed], [2, false]);
    const committed = cli(
      source,
      "--into",
      workspace,
      "--name",
      "Reviewed",
      "--allow-broken-links",
    );
    assert.equal(committed.status, 2);
    const result = committed.json();
    assert.equal(result.committed, true);
    assert.equal(result.newlyBrokenAuthoredLinks[0].id, "plan:D1");
    assert.ok(result.changes.keptNative.includes(planPath));
    const after = studio(workspace),
      state = await head(after);
    assert.ok(state.entities.some((e) => e.id === "plan:D1"));
    assert.ok(state.entities.some((e) => e.id === "plan:R9"));
    assert.equal(await textOf(after, state.id, "api.md"), "v2");
  }));
