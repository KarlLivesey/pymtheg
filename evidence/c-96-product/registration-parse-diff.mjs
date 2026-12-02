// SPDX-License-Identifier: MIT
// Compare the affected Rust parse inputs in the retained pnpm stores.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

const [production, previous, corrected] = process.argv.slice(2);
const importParser = async (dist) =>
  (await import(pathToFileURL(resolve(dist, "graph/languages/rust/parse.js"))))
    .parseRust;
const parseBefore = await importParser(previous);
const parseAfter = await importParser(corrected);
const pin = "ca0618973bc421cbf8a76e30d897ecf43d12029c";
const modes = {};
for (const mode of ["bare", "installed"]) {
  const directory = join(production, mode);
  const run = JSON.parse(readFileSync(join(directory, "run.json"), "utf8"));
  const [repo] = run.repos;
  assert.equal(repo.commit, pin);
  assert.equal(repo.outcome, "finished");
  const sqlite = join(
    directory, repo.attempt, "checkout/.pymtheg/rebuildable/graph.sqlite",
  );
  const db = new DatabaseSync(pathToFileURL(sqlite).href + "?immutable=1", {
    readOnly: true,
  });
  try {
    const rust = "json_extract(body,'$.module')='rust'";
    const marker = "json_type(body,'$.result.data.pairedToolRegistration')";
    const total = db.prepare(
      "SELECT count(*) AS count FROM graph_files WHERE " + rust,
    ).get().count;
    const retainedMarkers = db.prepare(
      `SELECT count(*) AS count FROM graph_files WHERE ${rust} AND ${marker}='integer'`,
    ).get().count;
    const retained = db.prepare(
      `SELECT path, json_extract(body,'$.text') AS text, ${marker} AS marker
      FROM graph_files WHERE ${rust} AND
      instr(json_extract(body,'$.text'),'cfg_attr') AND
      instr(json_extract(body,'$.text'),'register_tool') ORDER BY path`,
    ).all();
    const source = createHash("sha256");
    const parse = createHash("sha256");
    let markers = 0;
    for (const { path, text, marker } of retained) {
      const oldResult = await parseBefore({ path, text });
      const newResult = await parseAfter({ path, text });
      if (JSON.stringify(oldResult) !== JSON.stringify(newResult))
        throw new Error(path + " changed parse result");
      const marked = typeof newResult.data?.pairedToolRegistration === "number";
      assert.equal(marked, marker === "integer", path);
      markers += Number(marked);
      source.update(JSON.stringify([path, text]) + "\n");
      parse.update(JSON.stringify([path, newResult]) + "\n");
    }
    assert.equal(markers, retainedMarkers);
    modes[mode] = {
      totalRustFiles: total,
      comparedRustFiles: retained.length,
      markers,
      sourceSha256: source.digest("hex"),
      matchingParseSha256: parse.digest("hex"),
    };
  } finally {
    db.close();
  }
}
console.log(JSON.stringify({ pin, modes }, null, 2));
