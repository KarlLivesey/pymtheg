// SPDX-License-Identifier: MIT
// Packages a project declares that are not downloaded: graph index names
// them, per install root, with the project's own command and what it writes.
import "./isolated-config.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { executeGraph } from "../dist/graph/commands.js";

function project(files) {
  const root = mkdtempSync(join(tmpdir(), "pym-deps-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

test("graph index names the packages that aren't downloaded and the command for each install root", async () => {
  const cache = mkdtempSync(join(tmpdir(), "pym-gomod-"));
  mkdirSync(join(cache, "example.com/!there@v1.0.0"), { recursive: true });
  const saved = process.env.GOMODCACHE;
  process.env.GOMODCACHE = cache;
  try {
    const root = project({
      "package.json": JSON.stringify({
        name: "app",
        workspaces: ["packages/*"],
        dependencies: { "left-pad": "^1.3.0", "is-odd": "^3.0.0" },
      }),
      "package-lock.json": "{}",
      "node_modules/is-odd/package.json": "{}",
      "packages/lib/package.json": JSON.stringify({
        name: "lib",
        devDependencies: { app: "*", "@scope/util": "1.0.0" },
      }),
      "src/a.ts": "export const a = 1;\n",
      "tools/go.mod":
        "module example.com/tools\n\nrequire (\n\texample.com/There v1.0.0\n\texample.com/missing v0.2.0\n\texample.com/side v1.0.0 // indirect\n\texample.com/local v1.0.0\n)\n\nreplace example.com/local => ../local\n",
      "tools/main.go": "package main\n\nfunc main() {}\n",
    });
    const response = await executeGraph({ command: "index", root });
    assert.deepEqual(
      response.dependencies.map(
        ({ language, directory, missing, command }) => ({
          language,
          directory,
          missing,
          command,
        }),
      ),
      [
        {
          language: "go",
          directory: "tools",
          missing: ["example.com/missing"],
          command: "go mod download",
        },
        {
          language: "typescript",
          directory: ".",
          missing: ["@scope/util", "left-pad"],
          command: "npm ci",
        },
      ],
    );
    const warning = response.warnings.find(
      (w) => w.code === "dependencies-missing",
    );
    assert.match(
      warning.message,
      /these packages aren't downloaded: @scope\/util, left-pad/,
    );
    assert.match(
      warning.message,
      /yes: runs `npm ci` in the project and writes node_modules\//,
    );
    // A query does not look; only graph index does.
    const query = await executeGraph({ command: "status", root });
    assert.equal(query.dependencies, undefined);
  } finally {
    if (saved === undefined) delete process.env.GOMODCACHE;
    else process.env.GOMODCACHE = saved;
  }
});
