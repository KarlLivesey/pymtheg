// SPDX-License-Identifier: MIT
import "./isolated-config.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  readFile,
  writeFile,
  readdir,
  rm,
  mkdir,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  initializeWorkspace,
  findWorkspace,
} from "../dist/project/workspace.js";
import * as agentWorkspace from "../dist/mcp/workspace.js";
import * as studioService from "../dist/studio/service.js";
import * as queries from "../dist/studio/service-architecture-queries.js";

test("initialization preserves existing configuration and concurrent initializers publish one identity", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-init-concurrent-"));
  try {
    const config =
      '{"version":1,"scenarios":{},"sources":{"include":["design/**/*.pym"]}}';
    await mkdir(join(root, ".pymtheg"), { recursive: true });
    await writeFile(join(root, ".pymtheg/settings.json"), config);
    // What a run killed before it published .gitignore left: removed.
    await writeFile(
      join(
        root,
        ".pymtheg/..gitignore.0f8fad5b-d9cb-469f-a165-70867728950e.tmp",
      ),
      "# Local",
    );
    const results = await Promise.all(
      Array.from({ length: 8 }, () => initializeWorkspace(root)),
    );
    assert.equal(new Set(results.map((r) => r.workspace.id)).size, 1);
    assert.equal(results.filter((r) => r.created).length, 1);
    assert.equal(
      await readFile(join(root, ".pymtheg/settings.json"), "utf8"),
      config,
    );
    assert.deepEqual((await readdir(join(root, ".pymtheg"))).sort(), [
      ".gitignore",
      "design",
      "project.json",
      "settings.json",
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("invalid markers and metadata symlinks are refused without replacing data", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-init-invalid-")),
    outside = await mkdtemp(join(tmpdir(), "pym-init-outside-"));
  try {
    await symlink(outside, join(root, ".pymtheg"));
    await assert.rejects(initializeWorkspace(root), /symbolic link/);
    assert.deepEqual(await readdir(outside), []);
    await rm(join(root, ".pymtheg"));
    await mkdir(join(root, ".pymtheg"));
    // A linked design folder is refused before any file is written.
    await symlink(outside, join(root, ".pymtheg/design"));
    await assert.rejects(initializeWorkspace(root), /symbolic link/);
    assert.deepEqual(await readdir(outside), []);
    assert.deepEqual(await readdir(join(root, ".pymtheg")), ["design"]);
    await rm(join(root, ".pymtheg/design"));
    await writeFile(join(root, ".pymtheg/project.json"), "broken");
    await assert.rejects(initializeWorkspace(root), /Invalid project marker/);
    assert.equal(
      await readFile(join(root, ".pymtheg/project.json"), "utf8"),
      "broken",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test("MCP and Studio resolve an initialized project from a nested directory and expose the same identity", async () => {
  const { startStudio } = await import("../dist/studio/server.js");
  const root = await mkdtemp(join(tmpdir(), "pym-init-discovery-"));
  let agent, studio;
  try {
    await mkdir(join(root, "src"));
    // An already open MCP workspace sees a later init.
    const open = await agentWorkspace.openAgentWorkspace(root);
    assert.equal((await agentWorkspace.project(open)).workspace, null);
    const initialized = await initializeWorkspace(root, "A new design");
    assert.equal(
      (await agentWorkspace.project(open)).workspace.id,
      initialized.workspace.id,
    );
    await agentWorkspace.close(open);
    agent = await agentWorkspace.openAgentWorkspace(join(root, "src"));
    const info = await agentWorkspace.project(agent);
    assert.equal(info.root, root);
    assert.equal(info.workspace.id, initialized.workspace.id);
    assert.equal(info.totalFiles, 0);
    studio = await startStudio({ path: join(root, "src") });
    const project = await studioService.project(studio.service);
    assert.equal(project.root, root);
    assert.equal(project.workspace.id, initialized.workspace.id);
    assert.equal(project.files.length, 0);
    assert.equal(
      project.architectureAvailable,
      false,
      "An ignore file alone is not a saved architecture",
    );
  } finally {
    await (agent && agentWorkspace.close(agent));
    await studio?.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("moving an initialized project preserves its identity without storing the old absolute root", async () => {
  const { rename } = await import("node:fs/promises");
  const root = await mkdtemp(join(tmpdir(), "pym-init-move-"));
  try {
    const old = join(root, "original"),
      next = join(root, "renamed");
    const initial = await initializeWorkspace(old, "Portable design");
    await rename(old, next);
    const discovered = await findWorkspace(next);
    assert.equal(discovered.workspace.id, initial.workspace.id);
    assert.equal(discovered.root, next);
    assert.ok(
      !(await readFile(join(next, ".pymtheg/project.json"), "utf8")).includes(
        old,
      ),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Studio project setup uses the same identity and imports documentation only after explicit request", async () => {
  const { startStudio } = await import("../dist/studio/server.js");
  const root = await mkdtemp(join(tmpdir(), "pym-setup-api-"));
  let studio;
  try {
    await writeFile(
      join(root, "README.md"),
      "# Architecture\nNo production code yet.",
    );
    studio = await startStudio({ path: root });
    const call = (body) =>
      fetch(new URL("/api/project/initialize", studio.url), {
        method: "POST",
        headers: {
          Authorization: "Bearer " + studio.token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
    assert.equal(
      (await call({ root: "/tmp/outside", name: "Wrong" })).status,
      400,
    );
    const initial = await call({ name: "GUI project" });
    assert.equal(initial.status, 200);
    const preview = await initial.json();
    assert.equal(preview.documentation.status, "preview");
    assert.equal(
      (await studioService.project(studio.service)).workspace.id,
      preview.workspace.id,
    );
    assert.equal(
      (await queries.architectureOverview(studio.service.architecture)).index,
      null,
    );
    const importWith = () =>
      call({
        name: "GUI project",
        importDocuments: true,
        previewToken: preview.documentation.previewToken,
      });
    // Documentation changed after the displayed preview is refused.
    await writeFile(join(root, "README.md"), "# Architecture\nChanged.");
    assert.equal((await importWith()).status, 409);
    assert.equal(
      (await queries.architectureOverview(studio.service.architecture)).index,
      null,
    );
    await writeFile(
      join(root, "README.md"),
      "# Architecture\nNo production code yet.",
    );
    const imported = await importWith();
    assert.equal(imported.status, 200);
    assert.equal((await imported.json()).documentation.status, "imported");
    assert.equal(
      (
        await queries.architectureOverview(studio.service.architecture)
      ).index.documents.some((d) => d.path === "README.md"),
      true,
    );
  } finally {
    await studio?.close();
    await rm(root, { recursive: true, force: true });
  }
});
