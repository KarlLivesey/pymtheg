// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { createRequire } from "node:module";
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

const link = async (root, target, path) => {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await symlink(target, join(root, path));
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
  "  - checksum: 59f435b8",
  "    path: .yarn/plugins/@yarnpkg/plugin-conditions.cjs",
  "    spec: \"https://example.invalid/plugin-conditions.js\"",
  "releaseTool:",
  "  ignoreChanges:",
  '    - "@(!(native-modules|built-ins)).json"',
  "yarnPath: .yarn/releases/yarn-4.17.0.cjs",
  "",
].join("\n");

const babelOutput = [
  "catalog:",
  '  "@cspotcode/source-map-support": "^0.8.1"',
  '  "flru": "1.0.2"',
  "catalogs:",
  '  "dev":',
  '    "typescript": "6.0.2"',
  '  "babel-eslint--9":',
  '    "eslint": "9.0.0"',
  "compressionLevel: mixed",
  "",
].join("\n");

test("C-71: catalogs and compressionLevel are read as data and written afresh", () => {
  assert.equal(yarnSettings(babelSettings), babelOutput);
  // CRLF, a byte order mark, a column-0 sequence and quoted values.
  assert.equal(yarnSettings("\uFEFFplugins:\r\n- path: p.cjs\r\ncatalog:\r\n  'a': \"*\"\r\ncompressionLevel: 0\r\n"),
    'catalog:\n  "a": "*"\ncompressionLevel: 0\n');
  // `npm:` aliases are registry ranges.
  assert.equal(yarnSettings("catalog:\n  b: npm:@scope/b@^2.0.0\n"), 'catalog:\n  "b": "npm:@scope/b@^2.0.0"\n');
  assert.equal(yarnSettings("plugins:\n  - path: p.cjs\nyarnPath: y.cjs\n"), "");
  assert.equal(yarnSettings(""), "");
});

test("C-71 review: no other setting survives any YAML line break", () => {
  // A lone CR is a YAML line break: the old copier kept `plugins` here.
  for (const text of [
    "catalog:\n  a: ^1.0.0\rplugins:\n  - path: evil.cjs\n",
    "catalog:\r  a: ^1.0.0\ryarnPath: evil.cjs\r",
    "catalog:\r\n  a: ^1.0.0\r\nyarnPath: evil.cjs\r\n",
  ]) assert.equal(yarnSettings(text), 'catalog:\n  "a": "^1.0.0"\n');
  // Other characters some parsers break lines on are refused outright.
  for (const separator of ["\u0085", "\u2028", "\u2029", "\v", "\f"])
    assert.equal(yarnSettings(`catalog:\n  a: ^1.0.0${separator}yarnPath: evil.cjs\n`), undefined);
});

test("C-71 review: shapes outside the supported subset are refused, not copied", () => {
  for (const text of [
    "catalog: {a: ^1.0.0}\n", // flow mapping
    "catalog: &shared\n  a: ^1.0.0\n", // anchor
    "catalog:\n  a: *shared\n", // alias
    "catalog:\n  a: !!str ^1\n", // tag
    "catalog:\n  a: |\n    ^1\n", // block scalar
    "catalog:\n  <<: {a: ^1}\n", // merge key
    "catalog:\n  a: ^1.0.0\n  a: ^2.0.0\n", // duplicate entry
    "catalog:\n  a: ^1.0.0\ncatalog:\n  b: ^1.0.0\n", // duplicate block
    "catalog:\n  a:\n    b: ^1.0.0\n", // nested beyond a catalog
    "catalogs:\n  dev:\n    a: ^1.0.0\n   b: ^2.0.0\n", // uneven indentation
    "catalog:\n\ta: ^1.0.0\n", // tab indentation
    "catalog:\n  a: exec:./generate.js\n", // a protocol that runs code
    "catalog:\n  a: file:../a\n",
    "catalog:\n  a: null\n",
    "catalog:\n  \"bad name!\": ^1.0.0\n",
    "compressionLevel: 12\n",
    "foo: \"open\ncatalog:\n  a: ^1.0.0\"\n", // a quoted scalar over several lines
    "foo: [a,\ncatalog: b]\n", // a flow collection over several lines
    "%YAML 1.2\n---\ncatalog:\n  a: ^1.0.0\n",
  ]) assert.equal(yarnSettings(text), undefined, JSON.stringify(text));
  // Outside the subset but never naming the settings: nothing to copy.
  assert.equal(yarnSettings("plugins: [\n  a]\n"), "");
});

test("C-71: a Yarn 4 install reads only the rewritten settings from its own file", async () => {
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
    assert.equal(await readFile(join(root, setup.env.YARN_RC_FILENAME), "utf8"), babelOutput);
  } finally {
    await rm(root, { recursive: true });
  }
  // Without catalogs or a compression level no file is written.
  const plain = await fixture({
    "package.json": { packageManager: "yarn@4.9.2" },
    "yarn.lock": "__metadata:\n  version: 8\n",
    ".yarnrc.yml": "yarnPath: .yarn/releases/yarn.cjs\n",
  });
  try {
    assert.equal((await installation(plain, plain)).command, "corepack");
    assert.deepEqual((await readdir(plain)).sort(), [".yarnrc.yml", "package.json", "yarn.lock"]);
  } finally {
    await rm(plain, { recursive: true });
  }
  // Settings it cannot read safely make the install unavailable, with no file.
  const refused = await fixture({
    "package.json": { packageManager: "yarn@4.17.0" },
    "yarn.lock": "__metadata:\n  version: 10\n",
    ".yarnrc.yml": "catalog: {a: ^1.0.0}\n",
  });
  try {
    assert.deepEqual(await installation(refused, refused),
      { manager: "yarn", status: "unsupported", reason: "unsupported-yarn-settings" });
    assert.deepEqual((await readdir(refused)).sort(), [".yarnrc.yml", "package.json", "yarn.lock"]);
  } finally {
    await rm(refused, { recursive: true });
  }
});

test("C-71: a link to a same-named workspace's declared, unbuilt publish directory is installed", async () => {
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
    await link(root, "../drizzle-orm/dist", "node_modules/drizzle-orm");
    await link(root, "../../drizzle-orm/dist", "drizzle-zod/node_modules/drizzle-orm");
    await link(root, "../../../material/build", "packages/system/node_modules/@mui/material");
    assert.deepEqual(await missingPackages(root), ["packages/system: @mui/types", "packages/system: react"]);

    // Linked to the workspace itself (an ordinary workspace link).
    await link(root, "../../../types", "packages/system/node_modules/@mui/types");
    // A dangling link to a different workspace is missing.
    await link(root, "../../../other/build", "packages/system/node_modules/react");
    assert.deepEqual(await missingPackages(root), ["packages/system: react"]);

    // Outside the named workspace, or an existing directory without a manifest.
    await rm(join(root, "node_modules/drizzle-orm"));
    await link(root, "../other/dist", "node_modules/drizzle-orm");
    assert.deepEqual(await missingPackages(root), [".: drizzle-orm", "packages/system: react"]);
    await rm(join(root, "node_modules/drizzle-orm"));
    await mkdir(join(root, "drizzle-orm/dist"));
    await link(root, "../drizzle-orm/dist", "node_modules/drizzle-orm");
    const partial = [".: drizzle-orm", "drizzle-zod: drizzle-orm", "packages/system: react"];
    assert.deepEqual(await missingPackages(root), partial);
    await rm(join(root, "node_modules/drizzle-orm"));
    await mkdir(join(root, "node_modules/drizzle-orm"));
    assert.deepEqual(await missingPackages(root), partial);
  } finally {
    await rm(root, { recursive: true });
  }
});

test("C-71 review: only the declared publish directory or dependency path counts", async () => {
  const root = await fixture({
    "package.json": {
      devDependencies: { "@mui/material": "workspace:^", "drizzle-orm": "workspace:*", "@mui/types": "workspace:^" },
    },
    "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
    "packages/material/package.json": { name: "@mui/material", publishConfig: { directory: "build" } },
    "packages/drizzle/package.json": { name: "drizzle-orm" },
    "packages/types/package.json": { name: "@mui/types", publishConfig: { directory: "../../outside" } },
  });
  try {
    // Missing subdirectories that nothing declares.
    await link(root, "../../packages/material/anything", "node_modules/@mui/material");
    await link(root, "../packages/drizzle/dist", "node_modules/drizzle-orm");
    // A declared publish directory that leaves the workspace.
    await link(root, "../../outside", "node_modules/@mui/types");
    assert.deepEqual(await missingPackages(root), [".: @mui/material", ".: @mui/types", ".: drizzle-orm"]);
    await rm(join(root, "node_modules/@mui/material"));
    await link(root, "../../packages/material/build", "node_modules/@mui/material");
    assert.deepEqual(await missingPackages(root), [".: @mui/types", ".: drizzle-orm"]);
  } finally {
    await rm(root, { recursive: true });
  }
});

test("C-71 review 2: an absent output behind a link that leaves the checkout stays missing", async () => {
  const outside = await mkdtemp(join(tmpdir(), "sweep-outside-"));
  const root = await fixture({
    "package.json": { devDependencies: { "@mui/material": "workspace:^", "@mui/system": "workspace:^" } },
    "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
    "packages/material/package.json": { name: "@mui/material", publishConfig: { directory: "out/build" } },
    "packages/system/package.json": { name: "@mui/system", publishConfig: { directory: "build" } },
  });
  try {
    // The declared output is lexically inside the workspace, but `out` is an
    // existing link to a directory outside the checkout.
    await symlink(outside, join(root, "packages/material/out"));
    await link(root, "../../packages/material/out/build", "node_modules/@mui/material");
    // The same for the link's own directory: `node_modules/@mui` leads outside.
    await mkdir(join(outside, "scope"));
    await symlink("../../packages/system/build", join(outside, "scope/system"));
    await rm(join(root, "node_modules/@mui"), { recursive: true });
    await symlink(join(outside, "scope"), join(root, "node_modules/@mui"));
    await symlink("../../packages/material/out/build", join(outside, "scope/material"));
    assert.deepEqual(await missingPackages(root), [".: @mui/material", ".: @mui/system"]);
    // Inside the checkout the same layout counts.
    await rm(join(root, "packages/material/out"));
    await rm(join(root, "node_modules/@mui"));
    await link(root, "../../packages/material/out/build", "node_modules/@mui/material");
    await link(root, "../../packages/system/build", "node_modules/@mui/system");
    assert.deepEqual(await missingPackages(root), []);
  } finally {
    await rm(root, { recursive: true });
    await rm(outside, { recursive: true });
  }
});

test("C-71 review 4: an output reached through a link out and back, or a later `..`, stays missing", async () => {
  const outside = await mkdtemp(join(tmpdir(), "sweep-outside-"));
  const root = await fixture({
    "package.json": { devDependencies: { "@mui/material": "workspace:^", "drizzle-orm": "workspace:./drizzle-orm/dist" } },
    "pnpm-workspace.yaml": "packages:\n  - packages/*\n  - drizzle-orm\n",
    "packages/material/package.json": { name: "@mui/material", publishConfig: { directory: "out/build" } },
    "packages/material/real/.keep": "",
    "drizzle-orm/package.json": { name: "drizzle-orm" },
    "drizzle-orm/bridge-target/.keep": "",
  });
  try {
    // Exit and return: `out` leaves the checkout through a link that comes
    // back into the same workspace, so the output's real place is inside it.
    await symlink(join(root, "packages/material/real"), join(outside, "back"));
    await symlink(join(outside, "back"), join(root, "packages/material/out"));
    await link(root, "../../packages/material/out/build", "node_modules/@mui/material");
    // `bridge/../dist`: written, it names drizzle-orm/dist; followed, it is
    // `dist` beside wherever `bridge` leads.
    await symlink(join(outside), join(root, "drizzle-orm/bridge"));
    await link(root, "../drizzle-orm/bridge/../dist", "node_modules/drizzle-orm");
    assert.deepEqual(await missingPackages(root), [".: @mui/material", ".: drizzle-orm"]);

    // The forms pnpm writes, with `..` only leading, still count.
    await rm(join(root, "packages/material/out"));
    await rm(join(root, "node_modules/drizzle-orm"));
    await link(root, "../drizzle-orm/dist", "node_modules/drizzle-orm");
    assert.deepEqual(await missingPackages(root), []);
  } finally {
    await rm(root, { recursive: true });
    await rm(outside, { recursive: true });
  }
});

test("C-71 review: a dangling own link falls through to a parent's declared link, as Node resolves", async () => {
  // Drizzle's drizzle-kit: pnpm resolves `workspace:./drizzle-orm/dist`
  // under drizzle-kit, so its own link dangles outside drizzle-orm; Node
  // continues to the root's link, which the root declares with that path.
  const root = await fixture({
    "package.json": { devDependencies: { "drizzle-orm": "workspace:./drizzle-orm/dist" } },
    "pnpm-workspace.yaml": "packages:\n  - drizzle-orm\n  - drizzle-kit\n",
    "drizzle-orm/package.json": { name: "drizzle-orm" },
    "drizzle-kit/package.json": { name: "drizzle-kit", devDependencies: { "drizzle-orm": "workspace:./drizzle-orm/dist" } },
  });
  try {
    await link(root, "../drizzle-orm/dist", "drizzle-kit/node_modules/drizzle-orm");
    assert.deepEqual(await missingPackages(root), [".: drizzle-orm", "drizzle-kit: drizzle-orm"]);
    await link(root, "../drizzle-orm/dist", "node_modules/drizzle-orm");
    assert.deepEqual(await missingPackages(root), []);
    // Without the root's explicit path nothing declares that directory.
    await writeFile(join(root, "package.json"), JSON.stringify({ devDependencies: { "drizzle-orm": "workspace:*" } }));
    assert.deepEqual(await missingPackages(root), [".: drizzle-orm", "drizzle-kit: drizzle-orm"]);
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
    await link(root, "../eslint/eslint-plugin-internal", "node_modules/eslint-plugin-internal");
    assert.deepEqual(await missingPackages(root), []);
    // The wrong directory, or one Node cannot load, is missing.
    await rm(join(root, "node_modules/eslint-plugin-internal"));
    await link(root, "../eslint/empty", "node_modules/eslint-plugin-internal");
    assert.deepEqual(await missingPackages(root), [".: eslint-plugin-internal"]);
    await rm(join(root, "eslint/eslint-plugin-internal/index.js"));
    await rm(join(root, "node_modules/eslint-plugin-internal"));
    await link(root, "../eslint/eslint-plugin-internal", "node_modules/eslint-plugin-internal");
    assert.deepEqual(await missingPackages(root), [".: eslint-plugin-internal"]);
  } finally {
    await rm(root, { recursive: true });
  }
});

test("C-71 review: a link: entry must be the declared path even when it holds a package", async () => {
  const root = await fixture({
    "package.json": { devDependencies: { plugin: "link:tools/plugin", escape: "link:../outside" } },
    "tools/plugin/index.js/.keep": "", // a directory named index.js is not loadable
    "tools/other/package.json": { name: "plugin" },
  });
  try {
    await link(root, "../tools/other", "node_modules/plugin");
    await link(root, "../../outside", "node_modules/escape");
    assert.deepEqual(await missingPackages(root), [".: escape", ".: plugin"]);
    await rm(join(root, "node_modules/plugin"));
    await link(root, "../tools/plugin", "node_modules/plugin");
    assert.deepEqual(await missingPackages(root), [".: escape", ".: plugin"]);
    await writeFile(join(root, "tools/plugin/index.json"), "{}");
    assert.deepEqual(await missingPackages(root), [".: escape"]);
    // A plain directory copy at the declared name is not the declared link.
    await rm(join(root, "node_modules/plugin"));
    await mkdir(join(root, "node_modules/plugin"));
    await writeFile(join(root, "node_modules/plugin/package.json"), "{}");
    assert.deepEqual(await missingPackages(root), [".: escape", ".: plugin"]);
  } finally {
    await rm(root, { recursive: true });
  }
});

test("C-71 review 5: an existing link: entry must load from the declared directory itself", async () => {
  const outside = await mkdtemp(join(tmpdir(), "sweep-outside-"));
  const root = await fixture({
    "package.json": { devDependencies: { plugin: "link:tools/plugin" } },
    "tools/plugin/package.json": { name: "plugin", version: "2.0.0" },
    "vendor/tools/plugin/package.json": { name: "plugin", version: "1.0.0" },
    "vendor/node_modules/.keep": "",
  });
  try {
    // An aliased `node_modules` parent: as written the link names
    // tools/plugin, but it is followed from the alias's real directory.
    await mkdir(join(outside, "node_modules"));
    await mkdir(join(outside, "tools/plugin"), { recursive: true });
    await writeFile(join(outside, "tools/plugin/package.json"), JSON.stringify({ name: "plugin", version: "0.0.1" }));
    await symlink("../tools/plugin", join(outside, "node_modules/plugin"));
    await symlink(join(outside, "node_modules"), join(root, "node_modules"));
    assert.deepEqual(await missingPackages(root), [".: plugin"]);
    // The same alias inside the checkout loads the wrong package version.
    await rm(join(root, "node_modules"));
    await symlink("../tools/plugin", join(root, "vendor/node_modules/plugin"));
    await symlink("vendor/node_modules", join(root, "node_modules"));
    assert.deepEqual(await missingPackages(root), [".: plugin"]);
    // A real `node_modules` with the declared link counts.
    await rm(join(root, "node_modules"));
    await link(root, "../tools/plugin", "node_modules/plugin");
    assert.deepEqual(await missingPackages(root), []);
    // The manifest it would load must not itself be a link elsewhere.
    await rm(join(root, "tools/plugin/package.json"));
    await symlink("../../vendor/tools/plugin/package.json", join(root, "tools/plugin/package.json"));
    assert.deepEqual(await missingPackages(root), [".: plugin"]);
  } finally {
    await rm(root, { recursive: true });
    await rm(outside, { recursive: true });
  }
});

test("C-71 review 6: an existing manifest that is not a plain file declines before any index fallback", async () => {
  const root = await fixture({
    "package.json": { devDependencies: { plugin: "link:tools/plugin" } },
    "tools/plugin/index.js": "module.exports = {};\n",
    "tools/elsewhere/package.json": { name: "plugin", main: "other.js" },
  });
  try {
    await link(root, "../tools/plugin", "node_modules/plugin");
    // No manifest at all: Node loads index.js.
    assert.deepEqual(await missingPackages(root), []);
    // A manifest that is a link: Node would follow it and its `main`, so the
    // index file beside it is not what loads.
    await symlink("../elsewhere/package.json", join(root, "tools/plugin/package.json"));
    assert.deepEqual(await missingPackages(root), [".: plugin"]);
    // A manifest that is not a regular file.
    await rm(join(root, "tools/plugin/package.json"));
    await mkdir(join(root, "tools/plugin/package.json"));
    assert.deepEqual(await missingPackages(root), [".: plugin"]);
    // A regular manifest is what loads.
    await rm(join(root, "tools/plugin/package.json"), { recursive: true });
    await writeFile(join(root, "tools/plugin/package.json"), JSON.stringify({ name: "plugin" }));
    assert.deepEqual(await missingPackages(root), []);
  } finally {
    await rm(root, { recursive: true });
  }
});

test("C-71 review 7: without a manifest, the index Node selects first decides", async () => {
  const outside = await mkdtemp(join(tmpdir(), "sweep-outside-"));
  await writeFile(join(outside, "elsewhere.js"), "module.exports = 'outside';\n");
  // One project per case, so Node's resolution cache never carries over.
  const project = async (files, links = {}) => {
    const root = await fixture({ "package.json": { devDependencies: { plugin: "link:tools/plugin" } }, ...files });
    await mkdir(join(root, "tools/plugin"), { recursive: true });
    for (const [path, target] of Object.entries(links)) await symlink(target, join(root, path));
    await link(root, "../tools/plugin", "node_modules/plugin");
    return root;
  };
  // The real file the pinned Node loads for `plugin` from the project root.
  const selected = async (root) => {
    try {
      return relative(await realpath(root), createRequire(join(root, "package.json")).resolve("plugin"));
    } catch {
      return null;
    }
  };
  const roots = [];
  try {
    // Drizzle's shape: a regular index.js and no manifest.
    const drizzle = await project({ "tools/plugin/index.js": "module.exports = {};\n" });
    roots.push(drizzle);
    assert.equal(await selected(drizzle), "tools/plugin/index.js");
    assert.deepEqual(await missingPackages(drizzle), []);
    // Only a regular index.json.
    const json = await project({ "tools/plugin/index.json": "{}" });
    roots.push(json);
    assert.equal(await selected(json), "tools/plugin/index.json");
    assert.deepEqual(await missingPackages(json), []);
    // A linked index.js leading outside the checkout comes first: Node loads
    // it, so the regular index.json after it does not count.
    const linked = await project({ "tools/plugin/index.json": "{}" },
      { "tools/plugin/index.js": join(outside, "elsewhere.js") });
    roots.push(linked);
    // Node selects index.js and loads the file it links to, outside.
    assert.equal(join(await realpath(linked), await selected(linked)), join(await realpath(outside), "elsewhere.js"));
    assert.deepEqual(await missingPackages(linked), [".: plugin"]);
    // The same with the earlier redirected entry at index.json and a regular
    // index.node after it.
    const later = await project({ "tools/plugin/index.node": "" },
      { "tools/plugin/index.json": join(outside, "elsewhere.js") });
    roots.push(later);
    assert.deepEqual(await missingPackages(later), [".: plugin"]);
    // A real directory named index.js is skipped by Node, as here.
    const directory = await project({ "tools/plugin/index.js/.keep": "", "tools/plugin/index.json": "{}" });
    roots.push(directory);
    assert.equal(await selected(directory), "tools/plugin/index.json");
    assert.deepEqual(await missingPackages(directory), []);
    // A dangling link first is refused conservatively.
    const dangling = await project({ "tools/plugin/index.json": "{}" },
      { "tools/plugin/index.js": join(outside, "missing.js") });
    roots.push(dangling);
    assert.deepEqual(await missingPackages(dangling), [".: plugin"]);
  } finally {
    for (const root of roots) await rm(root, { recursive: true });
    await rm(outside, { recursive: true });
  }
});

test("C-106: a link: dependency on a parent workspace accepts the ascending-only link pnpm writes", async () => {
  // Nitro 925c1355: `playground` declares `nitro: link:..` and pnpm writes
  // `playground/node_modules/nitro -> ../..`, the checkout root, whose
  // manifest names `nitro`.
  const outside = await mkdtemp(join(tmpdir(), "sweep-outside-"));
  const root = await fixture({
    "package.json": { name: "nitro" },
    "pnpm-workspace.yaml": "packages:\n  - playground\n  - apps/*\n",
    "playground/package.json": { name: "playground", devDependencies: { nitro: "link:.." } },
    "apps/site/package.json": { name: "site", devDependencies: { helper: "workspace:*" } },
  });
  const entry = "playground/node_modules/nitro";
  const relink = async (target) => {
    await rm(join(root, entry), { force: true });
    await link(root, target, entry);
  };
  try {
    assert.deepEqual(await missingPackages(root), ["apps/site: helper", "playground: nitro"]);
    // The exact parent link counts.
    await relink("../..");
    assert.deepEqual(await missingPackages(root), ["apps/site: helper"]);
    // A different ascending-only link is not the declared path: `..` names
    // playground itself and `../../..` leaves the checkout.
    await relink("..");
    assert.deepEqual(await missingPackages(root), ["apps/site: helper", "playground: nitro"]);
    await relink("../../..");
    assert.deepEqual(await missingPackages(root), ["apps/site: helper", "playground: nitro"]);
    // Malformed and embedded-parent spellings of the same directory stay
    // refused: only `..` segments, with no empty or `.` segment, are used.
    for (const target of ["../../", "../../.", "./../..", "../../playground/..", "../..//"]) {
      await relink(target);
      assert.deepEqual(await missingPackages(root), ["apps/site: helper", "playground: nitro"], target);
    }
    // The nearest entry decides: a wrong own link is not rescued by the
    // root's link, while with no own entry the root's `..` link is used.
    await relink("..");
    await link(root, "..", "node_modules/nitro");
    assert.deepEqual(await missingPackages(root), ["apps/site: helper", "playground: nitro"]);
    await rm(join(root, entry));
    assert.deepEqual(await missingPackages(root), ["apps/site: helper"]);
    await rm(join(root, "node_modules"), { recursive: true });
    // A declaration that does not match the link: `link:../..` leaves the
    // checkout, and `link:./` is playground itself.
    for (const specifier of ["link:../..", "link:./", "link:../apps"]) {
      await writeFile(join(root, "playground/package.json"),
        JSON.stringify({ name: "playground", devDependencies: { nitro: specifier } }));
      await relink("../..");
      assert.deepEqual(await missingPackages(root), ["apps/site: helper", "playground: nitro"], specifier);
    }
    await writeFile(join(root, "playground/package.json"),
      JSON.stringify({ name: "playground", devDependencies: { nitro: "link:.." } }));
    assert.deepEqual(await missingPackages(root), ["apps/site: helper"]);
    // Other conventions are unchanged: a `workspace:*` dependency needs a
    // manifest through its entry, which `apps` lacks, and an ascending-only
    // link alone is not an unbuilt publish directory.
    await link(root, "../..", "apps/site/node_modules/helper");
    assert.deepEqual(await missingPackages(root), ["apps/site: helper"]);
    // Real path confinement: an aliased `node_modules` outside the checkout
    // holding the same `../..` text resolves elsewhere.
    await rm(join(root, "playground/node_modules"), { recursive: true });
    await mkdir(join(outside, "deep/node_modules"), { recursive: true });
    await writeFile(join(outside, "package.json"), JSON.stringify({ name: "nitro" }));
    await symlink("../..", join(outside, "deep/node_modules/nitro"));
    await symlink(join(outside, "deep/node_modules"), join(root, "playground/node_modules"));
    assert.deepEqual(await missingPackages(root), ["apps/site: helper", "playground: nitro"]);
    // The package check: the root's manifest must be a plain file.
    await rm(join(root, "playground/node_modules"));
    await relink("../..");
    assert.deepEqual(await missingPackages(root), ["apps/site: helper"]);
    await writeFile(join(outside, "manifest.json"), JSON.stringify({ name: "nitro" }));
    await rm(join(root, "package.json"));
    await symlink(join(outside, "manifest.json"), join(root, "package.json"));
    assert.deepEqual(await missingPackages(root), ["apps/site: helper", "playground: nitro"]);
  } finally {
    await rm(root, { recursive: true });
    await rm(outside, { recursive: true });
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

test("C-71 review: equivalent workspace spellings include and exclude the same directories", async () => {
  const root = await fixture({
    "package.json": { workspaces: ["./packages/*", "packages//b/", "!./packages/2*", "!packages/skip/"] },
    "packages/a/package.json": { dependencies: { a: "^1.0.0" } },
    "packages/b/package.json": { dependencies: { b: "^1.0.0" } },
    "packages/2.6/package.json": { dependencies: { two: "^1.0.0" } },
    "packages/skip/package.json": { dependencies: { skip: "^1.0.0" } },
    "outside/package.json": { dependencies: { outside: "^1.0.0" } },
  });
  try {
    assert.deepEqual(await missingPackages(root), ["packages/a: a", "packages/b: b"]);
    await writeFile(join(root, "package.json"), JSON.stringify({ workspaces: ["packages/*", "!./packages/./a", "../outside"] }));
    assert.deepEqual(await missingPackages(root),
      ["packages/2.6: two", "packages/b: b", "packages/skip: skip"]);
  } finally {
    await rm(root, { recursive: true });
  }
});
