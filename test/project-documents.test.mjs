// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { initializeWorkspace } from "../dist/project/workspace.js";
import {
  previewProjectDocumentation,
  projectDocumentation,
} from "../dist/project/documents.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import { spawnSync } from "node:child_process";
import { setupProject } from "../dist/project/setup.js";
import * as studio from "../dist/studio/service.js";
import * as queries from "../dist/studio/service-architecture-queries.js";
import * as edits from "../dist/architecture/edits.js";
import { architectureDocument } from "../dist/architecture/store-document.js";

test("documentation discovery offers existing design text without importing build output or creating a saved architecture", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-init-docs-"));
  try {
    await mkdir(join(root, "docs"));
    await mkdir(join(root, "dist"));
    await writeFile(join(root, "README.md"), "# Design\nKeep this exact text.");
    await writeFile(
      join(root, "docs", "architecture.json"),
      '{"unknownField":{"keep":true}}',
    );
    await writeFile(join(root, "docs", "notes.md"), "# Notes\n");
    // An image kept beside the documents is not a document.
    await writeFile(join(root, "docs", "logo.svg"), "<svg/>");
    await writeFile(join(root, "package.json"), "{}");
    await writeFile(
      join(root, "dist", "generated.md"),
      "not a design document",
    );
    const initialized = await initializeWorkspace(root);
    assert.deepEqual(
      (await projectDocumentation(root)).documents.map((d) => d.path),
      ["README.md", "docs/architecture.json", "docs/notes.md"],
    );
    const preview = await previewProjectDocumentation(
      root,
      initialized.workspace,
      false,
      new AbortController().signal,
    );
    assert.equal(preview.status, "preview");
    assert.equal(preview.committed, false);
    await assert.rejects(
      access(join(root, ".pymtheg/shared", "architecture.sqlite")),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("explicit documentation import retains source and preserves native planning across refresh", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-init-import-"));
  let service;
  try {
    await mkdir(join(root, "docs"));
    await writeFile(join(root, "docs", "design.md"), "# Design\nInitial plan");
    const initialized = await initializeWorkspace(root);
    const first = await previewProjectDocumentation(
      root,
      initialized.workspace,
      true,
      new AbortController().signal,
    );
    assert.equal(first.status, "imported");
    service = studio.createStudioService(root);
    const current = (await queries.architectureOverview(service.architecture))
      .index;
    await studio.savePlanItem(
      service,
      current.id,
      { ...newPlanItem("R01"), title: "Retain the decision" },
      "Requirement",
      new AbortController().signal,
    );
    await studio.close(service);
    service = null;
    await writeFile(join(root, "docs", "design.md"), "# Design\nRevised plan");
    const refreshed = await previewProjectDocumentation(
      root,
      initialized.workspace,
      true,
      new AbortController().signal,
    );
    assert.equal(refreshed.status, "imported");
    service = studio.createStudioService(root);
    const after = (await queries.architectureOverview(service.architecture))
      .index;
    assert.ok(after.entities.some((e) => e.id === "plan:R01"));
    assert.equal(
      (
        await architectureDocument(
          service.architecture,
          after.id,
          "docs/design.md",
        )
      ).text,
      "# Design\nRevised plan",
    );
    await studio.close(service);
    service = null;
    const unchanged = await previewProjectDocumentation(
      root,
      initialized.workspace,
      true,
      new AbortController().signal,
    );
    assert.equal(unchanged.status, "unchanged");
    assert.equal(unchanged.revision, after.id);
  } finally {
    await (service && studio.close(service));
    await rm(root, { recursive: true, force: true });
  }
});

test("cancelled documentation discovery does not publish an architecture", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-init-cancel-"));
  try {
    await writeFile(join(root, "README.md"), "# Design");
    const initialized = await initializeWorkspace(root);
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      previewProjectDocumentation(
        root,
        initialized.workspace,
        true,
        controller.signal,
      ),
      /abort/i,
    );
    await assert.rejects(
      access(join(root, ".pymtheg/shared", "architecture.sqlite")),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("CLI init offers a preview, imports only on request and reports unchanged repeats", async () => {
  const { spawnSync } = await import("node:child_process");
  const { resolve } = await import("node:path");
  const root = await mkdtemp(join(tmpdir(), "pym-init-docs-cli-"));
  try {
    await writeFile(
      join(root, "README.md"),
      "# Design\nRetain original bytes.",
    );
    const cli = (...args) =>
      spawnSync(
        process.execPath,
        [resolve("dist/cli/main.js"), "init", "--format", "json", ...args],
        { cwd: root, encoding: "utf8" },
      );
    const initial = cli();
    assert.equal(initial.status, 0, initial.stderr);
    const preview = JSON.parse(initial.stdout);
    assert.equal(preview.documentation.status, "preview");
    await assert.rejects(
      access(join(root, ".pymtheg/shared", "architecture.sqlite")),
    );
    const imported = cli("--import-docs");
    assert.equal(imported.status, 0, imported.stderr);
    assert.equal(JSON.parse(imported.stdout).documentation.status, "imported");
    const repeated = cli("--import-docs");
    assert.equal(repeated.status, 0, repeated.stderr);
    assert.equal(JSON.parse(repeated.stdout).documentation.status, "unchanged");
    assert.equal(
      JSON.parse(repeated.stdout).workspace.id,
      preview.workspace.id,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("init can resolve a real document conflict without switching workflows or losing either version", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-setup-review-"));
  const signal = new AbortController().signal;
  let service;
  try {
    await writeFile(join(root, "README.md"), "# Decision\nOriginal");
    const initial = await setupProject(root, "Shared plan", true, signal);
    service = studio.createStudioService(root);
    await edits.editArchitectureDocument(
      service.architecture,
      initial.documentation.revision,
      "README.md",
      "# Decision\nLocal review",
      "Local edit",
      signal,
    );
    await studio.close(service);
    service = null;
    await writeFile(join(root, "README.md"), "# Decision\nIncoming revision");
    const cli = (...args) =>
      spawnSync(
        process.execPath,
        [
          resolve("dist/cli/main.js"),
          "init",
          root,
          "--import-docs",
          "--format",
          "json",
          ...args,
        ],
        { encoding: "utf8" },
      );
    const blocked = cli();
    assert.equal(blocked.status, 2, blocked.stderr);
    const preview = JSON.parse(blocked.stdout).documentation;
    assert.equal(preview.status, "needs_review");
    assert.equal(preview.review.conflicts.length, 1);
    const conflict = preview.review.conflicts[0];
    const choices = join(root, ".choices.json");
    await writeFile(
      choices,
      JSON.stringify([
        {
          path: conflict.path,
          localHash: conflict.localHash,
          incomingHash: conflict.incomingHash,
          choice: "keep-both",
        },
      ]),
    );
    const done = cli("--resolutions", choices);
    assert.equal(done.status, 0, done.stderr + done.stdout);
    service = studio.createStudioService(root);
    const current = (await queries.architectureOverview(service.architecture))
      .index;
    const bodies = await Promise.all(
      current.documents.map((d) =>
        architectureDocument(service.architecture, current.id, d.path),
      ),
    );
    assert.ok(bodies.some((d) => d.text === "# Decision\nLocal review"));
    assert.ok(bodies.some((d) => d.text === "# Decision\nIncoming revision"));
    assert.equal(
      await readFile(join(root, "README.md"), "utf8"),
      "# Decision\nIncoming revision",
    );
  } finally {
    await (service && studio.close(service));
    await rm(root, { recursive: true, force: true });
  }
});

test("CLI refresh keeps the document selection established by init", async () => {
  const { mkdir } = await import("node:fs/promises");
  const root = await mkdtemp(join(tmpdir(), "pym-source-profile-"));
  let service;
  try {
    await mkdir(join(root, "docs"));
    await mkdir(join(root, "src"));
    await writeFile(join(root, "README.md"), "# Project");
    await writeFile(join(root, "docs", "design.md"), "# Plan");
    await writeFile(join(root, "package.json"), '{"private":true}');
    await writeFile(join(root, "src", "code.pym"), "flow main() -> Unit {}");
    const initial = await setupProject(
      root,
      "Same source",
      true,
      new AbortController().signal,
    );
    const refreshed = spawnSync(
      process.execPath,
      [
        resolve("dist/cli/main.js"),
        "import-architecture",
        root,
        "--into",
        root,
      ],
      { encoding: "utf8" },
    );
    assert.equal(refreshed.status, 0, refreshed.stderr + refreshed.stdout);
    const response = JSON.parse(refreshed.stdout);
    assert.equal(response.unchanged, true, JSON.stringify(response));
    assert.equal(response.revision, initial.documentation.revision);
    service = studio.createStudioService(root);
    const overview = await queries.architectureOverview(service.architecture);
    assert.equal(overview.sources.length, 1);
    assert.equal(overview.sources[0].selection, "project-documents");
    // The summary the project-document preview reads names the same sources.
    assert.deepEqual(
      (
        await queries.architectureOverview(
          service.architecture,
          undefined,
          true,
        )
      ).sources,
      overview.sources,
    );
    assert.ok(
      !overview.index.documents.some(
        (d) => d.path === "package.json" || d.path === "src/code.pym",
      ),
    );
  } finally {
    await (service && studio.close(service));
    await rm(root, { recursive: true, force: true });
  }
});
