// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { installation, missingPackages, yarnSettings } from "./install.mjs";

const fixture = async (files) => {
  const root = await mkdtemp(join(tmpdir(), "sweep-install-"));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), typeof content === "string" ? content : JSON.stringify(content));
  }
  return root;
};

// Babel's pinned .yarnrc.yml, shortened: catalogs, a cache-key setting and
// settings the sweep must not apply.
const babelSettings = [
  "approvedGitRepositories: null",
  "",
  "catalog:",
  '  "@cspotcode/source-map-support": ^0.8.1',
  "  flru: 1.0.2 # pinned",
  "",
  "catalogs:",
  "  dev:",
  "    typescript: 6.0.2",
  "",
  "  # Used in the eslint-version-test workflow",
  "  babel-eslint--9:",
  "    eslint: 9.0.0",
  "",
  "compressionLevel: mixed",
  "",
  "enableScripts: true",
  "plugins:",
  "  - path: .yarn/plugins/@yarnpkg/plugin-conditions.cjs",
  "    spec: \"https://example.invalid/plugin-conditions.js\"",
  "yarnPath: .yarn/releases/yarn-4.17.0.cjs",
  "",
].join("\n");

test("C-71: only the declarative catalog and cache-key blocks of .yarnrc.yml are kept", () => {
  assert.equal(yarnSettings(babelSettings), [
    "catalog:",
    '  "@cspotcode/source-map-support": ^0.8.1',
    "  flru: 1.0.2 # pinned",
    "",
    "catalogs:",
    "  dev:",
    "    typescript: 6.0.2",
    "",
    "  # Used in the eslint-version-test workflow",
    "  babel-eslint--9:",
    "    eslint: 9.0.0",
    "",
    "compressionLevel: mixed",
    "",
  ].join("\n"));
  assert.equal(yarnSettings(`﻿yarnPath: x.cjs\r\ncatalog: {left-pad: ^1.3.0}\r\nplugins: []\r\n`),
    "catalog: {left-pad: ^1.3.0}\n");
  // A top-level comment does not end a block; the next top-level key does.
  assert.equal(yarnSettings("catalog:\n# note\n  a: ^1.0.0\nnpmScopes:\n  x: {}\n"), "catalog:\n# note\n  a: ^1.0.0\n");
  assert.equal(yarnSettings("plugins:\n  - path: p.cjs\nyarnPath: y.cjs\n"), "");
  assert.equal(yarnSettings(""), "");
});

test("C-71: a Yarn 4 install reads the copied settings from its own configuration file", async () => {
  const root = await fixture({
    "package.json": { packageManager: "yarn@4.17.0", devDependencies: { typescript: "catalog:dev" } },
    "yarn.lock": "__metadata:\n  version: 10\n  cacheKey: 10\n",
    ".yarnrc.yml": babelSettings,
  });
  try {
    const setup = await installation(root, root);
    assert.deepEqual(setup.args, ["install", "--immutable", "--mode=skip-build"]);
    assert.equal(setup.env.YARN_IGNORE_PATH, "1");
    assert.equal(setup.env.YARN_ENABLE_SCRIPTS, "false");
    assert.match(setup.env.YARN_RC_FILENAME, /^\.pymtheg-sweep-[\da-f-]+\.yarnrc$/);
    const written = await readFile(join(root, setup.env.YARN_RC_FILENAME), "utf8");
    assert.equal(written, yarnSettings(babelSettings));
    assert.doesNotMatch(written, /plugins|yarnPath|enableScripts/);
  } finally {
    await rm(root, { recursive: true });
  }
  // Without declarative settings no file is written.
  const plain = await fixture({
    "package.json": { packageManager: "yarn@4.9.2" },
    "yarn.lock": "__metadata:\n  version: 8\n",
    ".yarnrc.yml": "yarnPath: .yarn/releases/yarn.cjs\n",
  });
  try {
    await installation(plain, plain);
    assert.deepEqual((await readdir(plain)).sort(), [".yarnrc.yml", "package.json", "yarn.lock"]);
  } finally {
    await rm(plain, { recursive: true });
  }
});

test("C-71: a pnpm link to a same-named workspace's unbuilt publish directory is installed", async () => {
  const root = await fixture({
    "package.json": { devDependencies: { "drizzle-orm": "workspace:./drizzle-orm/dist" } },
    "pnpm-workspace.yaml": "packages:\n  - drizzle-orm\n  - drizzle-zod\n  - packages/*\n  - other\n",
    "drizzle-orm/package.json": { name: "drizzle-orm" },
    "drizzle-zod/package.json": { name: "drizzle-zod", devDependencies: { "drizzle-orm": "link:../drizzle-orm/dist" } },
    "packages/material/package.json": { name: "@mui/material", publishConfig: { directory: "build" } },
    "packages/system/package.json": {
      name: "@mui/system",
      dependencies: { "@mui/material": "workspace:^", "@mui/types": "workspace:^", react: "^19.0.0" },
    },
    "packages/types/package.json": { name: "@mui/types" },
    "other/package.json": { name: "other" },
    "other/build/readme.txt": "built output without a manifest",
  });
  try {
    await mkdir(join(root, "node_modules/@mui"), { recursive: true });
    await mkdir(join(root, "packages/system/node_modules/@mui"), { recursive: true });
    await symlink("../drizzle-orm/dist", join(root, "node_modules/drizzle-orm"));
    await mkdir(join(root, "drizzle-zod/node_modules"));
    await symlink("../../drizzle-orm/dist", join(root, "drizzle-zod/node_modules/drizzle-orm"));
    await symlink("../../../material/build", join(root, "packages/system/node_modules/@mui/material"));
    assert.deepEqual(await missingPackages(root), ["packages/system: @mui/types", "packages/system: react"]);

    // Linked to the workspace itself (an ordinary workspace link).
    await symlink("../../../types", join(root, "packages/system/node_modules/@mui/types"));
    assert.deepEqual(await missingPackages(root), ["packages/system: react"]);

    // A dangling link to a different workspace, or to anything outside the
    // named workspace, is missing; so is a link whose target exists but is not
    // a package (a partial build).
    await mkdir(join(root, "packages/system/node_modules"), { recursive: true });
    await symlink("../../../other/build", join(root, "packages/system/node_modules/react"));
    assert.deepEqual(await missingPackages(root), ["packages/system: react"]);
    await rm(join(root, "node_modules/drizzle-orm"));
    await symlink("../other/dist", join(root, "node_modules/drizzle-orm"));
    assert.deepEqual(await missingPackages(root), [".: drizzle-orm", "packages/system: react"]);
    await rm(join(root, "node_modules/drizzle-orm"));
    await mkdir(join(root, "drizzle-orm/dist"));
    await symlink("../drizzle-orm/dist", join(root, "node_modules/drizzle-orm"));
    const partial = [".: drizzle-orm", "drizzle-zod: drizzle-orm", "packages/system: react"];
    assert.deepEqual(await missingPackages(root), partial);
    // A plain directory without a manifest is missing.
    await rm(join(root, "node_modules/drizzle-orm"));
    await mkdir(join(root, "node_modules/drizzle-orm"));
    assert.deepEqual(await missingPackages(root), partial);
  } finally {
    await rm(root, { recursive: true });
  }
});

test("C-71: a link: dependency counts only when its link reaches the declared loadable directory", async () => {
  const root = await fixture({
    "package.json": { devDependencies: { "eslint-plugin-internal": "link:eslint/eslint-plugin-internal" } },
    "eslint/eslint-plugin-internal/index.js": "module.exports = {};\n",
    "eslint/empty/.keep": "",
  });
  try {
    assert.deepEqual(await missingPackages(root), [".: eslint-plugin-internal"]);
    await mkdir(join(root, "node_modules"));
    await symlink("../eslint/eslint-plugin-internal", join(root, "node_modules/eslint-plugin-internal"));
    assert.deepEqual(await missingPackages(root), []);
    // The wrong directory, or one Node cannot load, is missing.
    await rm(join(root, "node_modules/eslint-plugin-internal"));
    await symlink("../eslint/empty", join(root, "node_modules/eslint-plugin-internal"));
    assert.deepEqual(await missingPackages(root), [".: eslint-plugin-internal"]);
    await rm(join(root, "eslint/eslint-plugin-internal/index.js"));
    await rm(join(root, "node_modules/eslint-plugin-internal"));
    await symlink("../eslint/eslint-plugin-internal", join(root, "node_modules/eslint-plugin-internal"));
    assert.deepEqual(await missingPackages(root), [".: eslint-plugin-internal"]);
  } finally {
    await rm(root, { recursive: true });
  }
});

test("C-71: workspace patterns with a wildcard inside a segment include and exclude directories", async () => {
  const root = await fixture({
    "package.json": { name: "root" },
    "pnpm-workspace.yaml": "packages:\n  - 'examples/vue/*'\n  - '!examples/vue/2*'\n  - 'tools/*-kit'\n",
    "examples/vue/2.6-basic/package.json": { dependencies: { vue: "^2.6.0" } },
    "examples/vue/2.7-basic/package.json": { dependencies: { vue: "^2.7.0" } },
    "examples/vue/basic/package.json": { dependencies: { vue: "^3.5.0" } },
    "tools/build-kit/package.json": { dependencies: { esbuild: "^0.28.0" } },
    "tools/build/package.json": { dependencies: { rollup: "^4.0.0" } },
  });
  try {
    assert.deepEqual(await missingPackages(root), ["examples/vue/basic: vue", "tools/build-kit: esbuild"]);
  } finally {
    await rm(root, { recursive: true });
  }
});
