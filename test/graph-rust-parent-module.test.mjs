// SPDX-License-Identifier: MIT
import "./isolated-config.mjs";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  indexProject,
  LanguageRegistry,
  SqliteGraphStore,
} from "../dist/graph/index.js";
import rust from "../dist/graph/languages/rust/index.js";
import { compareRows, storeRows } from "../scripts/reindex/dump.mjs";

const cargo = `[package]
name = "parent_module"
version = "0.1.0"
edition = "2024"

[[bin]]
name = "probe"
path = "tools/nested/main.rs"
`;
const importer = (path) =>
  `#[path = "${path}"] mod chosen;
fn main() { chosen::pick(); }`;
const registry = () => new LanguageRegistry([rust]);
const from = "tools/nested/main.rs";

async function fixture(run) {
  const scratch = await mkdtemp(join(tmpdir(), "pymtheg-parent-module-"));
  const root = join(scratch, "source");
  const database = join(scratch, "graph.sqlite");
  const store = new SqliteGraphStore(database, "parent-module");
  const write = async (file, text) => {
    const path = join(root, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
  };
  const answer = async () => {
    const report = await indexProject(root, registry(), store);
    assert.deepEqual(report.analysisErrors, []);
    assert.deepEqual(report.resolutionErrors, []);
    const call = store
      .links()
      .find((link) => link.file === from && link.kind === "calls");
    assert.equal(call?.targetName, "chosen::pick");
    const target = store
      .findSymbols()
      .find((item) => item.id === call.targetId);
    return { resolution: call.resolution, file: target?.file };
  };
  try {
    await write("Cargo.toml", cargo);
    await write("shared/mod.rs", "pub fn pick() -> u8 { 1 }");
    await write("other/mod.rs", "pub fn pick() -> u16 { 2 }");
    await run({ root, scratch, database, write, answer });
  } finally {
    store.close();
    await rm(scratch, { recursive: true, force: true });
  }
}

test("a leading-parent module path selects the captured file and refreshes after an edit", async () => {
  await fixture(async ({ root, scratch, database, write, answer }) => {
    await write(from, importer("../../shared/mod.rs"));
    assert.deepEqual(await answer(), {
      resolution: "resolved",
      file: "shared/mod.rs",
    });
    await write(from, importer("../../other/mod.rs"));
    assert.deepEqual(await answer(), {
      resolution: "resolved",
      file: "other/mod.rs",
    });
    const coldPath = join(scratch, "cold.sqlite");
    const cold = new SqliteGraphStore(coldPath, "parent-module");
    try {
      await indexProject(root, registry(), cold);
    } finally {
      cold.close();
    }
    assert.deepEqual(compareRows(storeRows(database), storeRows(coldPath)), []);
  });
});

test("parent paths with unchecked components or destinations stay unverified", async () => {
  await fixture(async ({ write, answer }) => {
    for (const path of [
      "../../../shared/mod.rs",
      "../../missing/mod.rs",
      "child/../../../shared/mod.rs",
      "../../shared/./mod.rs",
    ]) {
      await write(from, importer(path));
      assert.notEqual((await answer()).resolution, "resolved", path);
    }
  });
});
