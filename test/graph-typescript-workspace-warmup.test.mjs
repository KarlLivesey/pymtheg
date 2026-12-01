// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DependencyInputs } from "../dist/graph/dependency-inputs.js";
import { projectModel } from "../dist/graph/languages/typescript/project.js";

test("installed workspace packages keep the workspace warm-up policy", async () => {
  const root = await mkdtemp(join(tmpdir(), "pymtheg-workspace-warmup-"));
  try {
    await mkdir(join(root, "packages", "kit"), { recursive: true });
    await mkdir(join(root, "node_modules"));
    await symlink("../packages/kit", join(root, "node_modules", "kit"), "dir");

    const files = [{ path: "packages/kit/index.ts", text: "export {};" }];
    const member = {
      path: "packages/kit/package.json",
      text: '{"name":"kit","version":"1.0.0"}',
    };
    const workspace = {
      path: "package.json",
      text: '{"private":true,"workspaces":["packages/*"]}',
    };
    const installed = new DependencyInputs(root, "typescript");
    assert.equal(installed.directoryExists("node_modules/kit"), true);
    assert.equal(
      projectModel(files, [workspace, member]).hasWorkspacePackages,
      true,
    );
    assert.equal(
      projectModel(files, [workspace, member], installed).hasWorkspacePackages,
      true,
    );
    assert.equal(
      projectModel(files, [member], installed).hasWorkspacePackages,
      false,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
