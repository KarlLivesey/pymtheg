// SPDX-License-Identifier: MIT
// On the pinned dev server: node rust-use-head-ambiguity.mjs BASE CANDIDATE
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const builds = process.argv.slice(2).map((path) => resolve(path));
assert.equal(builds.length, 2);
const root = await mkdtemp(join(tmpdir(), "pym-rust-use-ambiguity-"));
const packageFile = (name, dependency = "") =>
  `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n${dependency}\n`;
const glob = "use inner::*;\n";
const source = [
  "mod inner { pub mod dep { pub fn hit() {} } }\n",
  glob,
  "use dep::hit;\n",
  "pub fn run() { hit(); }\n",
].join("");
const files = {
  "Cargo.toml": '[workspace]\nmembers = ["app", "dep"]\nresolver = "2"\n',
  "app/Cargo.toml": packageFile(
    "app",
    '[dependencies]\ndep = { path = "../dep" }',
  ),
  "app/src/lib.rs": source,
  "dep/Cargo.toml": packageFile("dep"),
  "dep/src/lib.rs": "pub fn hit() {}\n",
};

async function graph(build) {
  const load = (file) => import(pathToFileURL(join(build, "dist", file)).href);
  const { indexProject, LanguageRegistry, SqliteGraphStore } =
    await load("graph/index.js");
  const { default: rust } = await load("graph/languages/rust/index.js");
  const store = new SqliteGraphStore(":memory:", "use-ambiguity");
  try {
    const report = await indexProject(
      root,
      new LanguageRegistry([rust]),
      store,
    );
    assert.deepEqual(report.analysisErrors, []);
    assert.deepEqual(report.resolutionErrors, []);
    const symbols = new Map(store.findSymbols().map((s) => [s.id, s]));
    const sites = store
      .links()
      .filter(
        (link) =>
          (link.kind === "imports" && link.targetName === "dep::hit") ||
          (link.kind === "calls" && link.targetName === "hit"),
      );
    assert.equal(sites.length, 2);
    return sites.map((link) => {
      const target = symbols.get(link.targetId);
      return {
        kind: link.kind,
        resolution: link.resolution,
        target: target && `${target.file}#${target.identity}`,
      };
    });
  } finally {
    store.close();
  }
}

function rustc() {
  const check = spawnSync(
    "cargo",
    ["check", "--offline", "--message-format=json"],
    {
      cwd: root,
      encoding: "utf8",
    },
  );
  assert.equal(check.error, undefined);
  const codes = check.stdout
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line).message?.code?.code)
    .filter(Boolean);
  return { exit: check.status, codes };
}

try {
  for (const [name, content] of Object.entries(files)) {
    const path = join(root, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  }
  const withConflict = {
    rustc: rustc(),
    base: await graph(builds[0]),
    candidate: await graph(builds[1]),
  };
  assert.equal(withConflict.rustc.exit, 101);
  assert.ok(withConflict.rustc.codes.includes("E0659"));
  assert.ok(
    withConflict.base.every(
      ({ target }) => target === "app/src/lib.rs#inner::dep::hit",
    ),
  );
  assert.ok(
    withConflict.candidate.every(
      ({ target }) => target === "dep/src/lib.rs#hit",
    ),
  );
  await writeFile(join(root, "app/src/lib.rs"), source.replace(glob, ""));
  const withoutGlob = { rustc: rustc(), candidate: await graph(builds[1]) };
  assert.equal(withoutGlob.rustc.exit, 0);
  assert.ok(
    withoutGlob.candidate.every(
      ({ target }) => target === "dep/src/lib.rs#hit",
    ),
  );
  console.log(JSON.stringify({ withConflict, withoutGlob }, null, 2));
} finally {
  await rm(root, { recursive: true, force: true });
}
