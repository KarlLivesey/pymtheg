// SPDX-License-Identifier: MIT
// What the indexer will rely on in a graph stored by number: one run holds it
// at a time, a killed run leaves its parsed files and nothing else, and a
// finish shows readers the whole graph at once, equal row for row to the
// graph of the store in use. One store goes through all of it.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileFacts } from "../dist/graph/identity.js";
import {
  discoverLanguages,
  indexProject,
  openSqliteGraphStore,
} from "../dist/graph/index.js";
import * as analysed from "../dist/graph/numbered/analysed.js";
import * as contexts from "../dist/graph/numbered/contexts.js";
import * as decisions from "../dist/graph/numbered/decisions.js";
import { newFileNumber, symbolKey } from "../dist/graph/numbered/keys.js";
import * as parsed from "../dist/graph/numbered/parsed.js";
import * as run from "../dist/graph/numbered/run.js";
import * as numbered from "../dist/graph/numbered/store.js";
import { graphStorage } from "../dist/graph/store.js";
import { compareRows } from "../scripts/reindex/dump.ts";
import { comparableRows, numberedRows } from "../scripts/reindex/numbered.ts";

const SOURCES = {
  "go.mod": "module example.com/m\n\ngo 1.22\n",
  "a/a.go":
    'package a\n\nimport "fmt"\n\n// Shape has an area.\ntype Shape interface{ Area() int }\n\ntype Square struct{}\n\nfunc (Square) Area() int { return 1 }\n\nfunc Print(s Shape) { fmt.Println(s.Area()) }\n',
  "b/b.go":
    'package b\n\nimport "example.com/m/a"\n\nfunc B() { a.Print(a.Square{}); missing() }\n',
  "broken.go": "package m\n\nfunc {{{\n",
  "Cargo.toml": '[package]\nname = "r"\nversion = "0.1.0"\nedition = "2021"\n',
  "src/lib.rs":
    "#[cfg(unix)]\nfn os() {}\n#[cfg(windows)]\nfn os() {}\npub fn run() { os(); String::new(); }\n",
  "web/one.ts":
    "/** Adds one. */\nexport function one(n: number) { return n + 1; }\n",
  // A name UTF-8 cannot hold.
  "web/half.ts": 'import "\\ud800";\n',
  "web/two.ts":
    'import { one } from "./one";\nexport const two = () => one(one(0));\nMath.max(two(), 1);\nclass Cat { speak() {} }\nclass Dog { speak() {} }\nexport const speak = (pet: Cat | Dog) => pet.speak();\n',
};

/** The store's files with what was decided for each, as an index hands them over. */
function recordedFiles(store) {
  const storage = graphStorage(store);
  const byFile = Map.groupBy(storage.links(), (link) => link.file);
  return storage.files().map((file) => {
    const links = byFile.get(file.path) ?? [];
    const drafts = fileFacts(store.projectId, file).links;
    const positions = new Map(drafts.map(({ id }, i) => [id, i]));
    const decided = links
      .filter((link) => link.origin === "parse")
      .map((link) => {
        const position = positions.get(link.id);
        const changed =
          JSON.stringify(link.data) !== JSON.stringify(drafts[position].data);
        const { targetId, candidates, libraries, resolution, data } = link;
        const targets = { targetId, candidates, libraries, resolution };
        return { position, ...targets, ...(changed ? { data } : {}) };
      });
    return {
      file,
      decided,
      added: links.filter((link) => link.origin === "analysis"),
      parseFailed: storage.isParseFailure(file.path),
    };
  });
}

test("a first index by number survives a second run, a kill and a restart", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "pym-numbered-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(SOURCES)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const inUse = join(root, "in-use.sqlite");
  const current = openSqliteGraphStore(inUse);
  await indexProject(root, await discoverLanguages(), graphStorage(current));
  const files = recordedFiles(current);
  const { projectId } = current;
  const contextFiles = graphStorage(current).contexts();
  graphStorage(current).close();
  const recorded = join(root, "recorded.json");
  writeFileSync(recorded, JSON.stringify(files));

  const graph = join(root, "numbered.sqlite");
  const store = numbered.openNumberedStore(graph, projectId);
  assert.equal(run.claimFirstIndex(store), true);
  // This run's transaction stays open; the child's claim has to wait for it.
  parsed.writeParsedFile(store, files[0].file);
  const child = fork(
    new URL("graph-numbered-store-child.mjs", import.meta.url),
    [graph, recorded],
  );
  t.after(() => child.kill("SIGKILL"));
  const said = [];
  child.on("message", ({ state }) => said.push(state));
  const until = async (state) => {
    while (!said.includes(state)) {
      assert.equal(child.exitCode, null, `the child ended before ${state}`);
      await Promise.race([once(child, "message"), once(child, "exit")]);
    }
  };
  await until("waiting");
  numbered.commitWrites(store);
  await until("writing");
  assert.deepEqual(said, ["waiting", "claimed", "writing"]);
  // The parsed files answer a reader while the other run writes.
  const reader = numbered.openNumberedStore(graph, projectId, {
    readOnly: true,
  });
  for (const { file } of files)
    assert.deepEqual(parsed.parsedFile(reader, file.path), file);
  assert.equal(run.isFinished(reader), false);
  child.kill("SIGKILL");
  await once(child, "exit");
  assert.throws(() => parsed.writeParsedFile(store, files[0].file), {
    name: "GraphIndexTakenOver",
  });

  // The restart keeps the parsed files that did not change, and no more.
  assert.equal(run.claimFirstIndex(store), true);
  const rowsOf = (table) =>
    store.db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;
  for (const table of ["result", "symbol", "link", "candidate", "library_use"])
    assert.equal(rowsOf(table), 0, table);
  const changed = files.at(-1).file.path;
  parsed.keepParsedFiles(
    store,
    ({ path }) => path !== changed && path !== "removed.go",
  );
  assert.deepEqual(
    files
      .map(({ file }) => file.path)
      .filter((path) => !parsed.parsedFile(store, path)),
    [changed],
  );
  // A parse too long for the finished graph to take over all its pages.
  const { file: last } = files.at(-1);
  const diagnostics = [{ message: "long ".repeat(100_000) }];
  const long = { ...last.result, diagnostics };
  parsed.writeParsedFile(store, { ...last, result: long });
  parsed.finishParsedFiles(store);
  contexts.writeContexts(store, contextFiles);
  for (const { file, parseFailed } of files.slice(1))
    analysed.writeAnalysedFile(store, file, parseFailed);
  // A write that fails is undone with those that share its transaction.
  numbered.commitWrites(store);
  assert.throws(() => run.finishFirstIndex(store), /has not been analysed/);
  analysed.writeAnalysedFile(store, files[0].file, files[0].parseFailed);
  analysed.finishAnalysedFiles(store);
  // A decision that changes a link's data leaves the analysed data in place,
  // and one written again replaces the one before, its data with it.
  const changedData = () =>
    store.db
      .prepare(
        "SELECT count(*) AS n FROM link l JOIN decided_link d ON d.id=l.id WHERE l.data IS NOT d.data",
      )
      .get().n;
  const decide = (change) => {
    for (const { file, decided, added } of files)
      decisions.writeDecisions(store, file.path, decided.map(change), added);
  };
  decide((link) => ({ ...link, data: { uncertainty: "asked before" } }));
  assert.ok(changedData() > 0);
  decide((link) => link);
  assert.equal(changedData(), 0);
  numbered.commitWrites(store);

  // A read begun before the finish goes on with the parsed files. Without a
  // write-ahead log the finish would wait for it.
  if (store.writeAheadLog) reader.db.exec("BEGIN");
  assert.ok(parsed.parsedFile(reader, changed));
  // Stopped just before it gives the parsed files' pages back.
  const { exec } = store.db;
  store.db.exec = (sql) => {
    if (sql.includes("incremental_vacuum")) throw Error("stopped");
    return exec.call(store.db, sql);
  };
  assert.throws(() => run.finishFirstIndex(store), /stopped/);
  if (store.writeAheadLog) {
    assert.ok(parsed.parsedFile(reader, changed));
    reader.db.exec("COMMIT");
  }
  assert.equal(run.isFinished(reader), true);
  numbered.closeNumberedStore(reader);
  assert.equal(run.claimFirstIndex(store), false);
  const sparePages = ({ db }) =>
    db.prepare("PRAGMA freelist_count").get().freelist_count;
  assert.ok(sparePages(store) > 0);
  numbered.closeNumberedStore(store);
  const reopened = numbered.openNumberedStore(graph, projectId);
  assert.equal(sparePages(reopened), 0);
  numbered.closeNumberedStore(reopened);

  // The last file's last key is the last one a double holds exactly.
  assert.equal(
    symbolKey(newFileNumber(2 ** 29 - 1), 2 ** 24 - 1),
    Number.MAX_SAFE_INTEGER,
  );
  assert.throws(() => newFileNumber(2 ** 29), /no number left/);

  const rows = comparableRows(inUse);
  for (const [table, lines] of Object.entries(rows))
    assert.ok(lines.length, `the project has no ${table}`);
  assert.deepEqual(compareRows(rows, numberedRows(graph)), []);
});
