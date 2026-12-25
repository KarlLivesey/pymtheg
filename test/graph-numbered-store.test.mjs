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
import { discoverLanguages, indexProject } from "../dist/graph/index.js";
import * as analysed from "../dist/graph/numbered/analysed.js";
import * as contexts from "../dist/graph/numbered/contexts.js";
import * as decisions from "../dist/graph/numbered/decisions.js";
import { newFileNumber, symbolKey } from "../dist/graph/numbered/keys.js";
import * as edited from "../dist/graph/numbered/edits.js";
import * as parsed from "../dist/graph/numbered/parsed.js";
import * as reads from "../dist/graph/numbered/reads.js";
import * as indexRun from "../dist/graph/numbered/index-run.js";
import * as run from "../dist/graph/numbered/run.js";
import { numberedStorage } from "../dist/graph/numbered/storage.js";
import * as numbered from "../dist/graph/numbered/store.js";
import { openGraphReads } from "../dist/graph/reads.js";
import {
  folderChildren,
  folderLinkCounts,
} from "../dist/graph/store-folders.js";
import { readCompletedAnalysis } from "../dist/graph/store-run-state.js";
import { refreshRollup } from "../dist/graph/store-rollup.js";
import { graphCommandState } from "../dist/graph/store.js";
import {
  graphStorage,
  openSqliteGraphStore,
} from "../dist/graph/store-today.js";
import { graphWork } from "../dist/graph/work.js";
import {
  compareReads,
  numberedDifferences,
  recordedFiles,
  writeNumbered,
} from "../scripts/reindex/numbered.ts";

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

/** The one list of questions, put to a graph of each layout. */
const assertSameReads = (stored, numberedGraph, units) =>
  assert.deepEqual(
    compareReads(stored, numberedGraph, { units }).filter(
      ({ different }) => different.length,
    ),
    [],
  );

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
  const { projectId } = current;
  const contextFiles = graphStorage(current).contexts();
  // A decision that changed a link's data: its file keeps the analysed data.
  const { changes } = current.db
    .prepare(
      "UPDATE graph_links SET body=json_set(body,'$.data.uncertainty','decided') WHERE id=(SELECT min(id) FROM graph_links WHERE origin='parse')",
    )
    .run();
  assert.equal(changes, 1);
  refreshRollup(current.db);
  graphStorage(current).close();
  const stored = openGraphReads(inUse);
  const files = recordedFiles(stored);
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
    assert.deepEqual(reads.getFile(reader, file.path), file);
  assert.equal(run.isFinished(reader), false);
  child.kill("SIGKILL");
  await once(child, "exit");
  // The run that lost the store says so, also where it reads what is gone.
  const { heldLinks } = store;
  const links = files[0].file.result.links;
  Object.assign(store, { readsAnalysed: true, heldLinks: { at: () => links } });
  assert.throws(() => reads.analysisLinks(store, files[0].file.module), {
    name: "GraphIndexTakenOver",
  });
  Object.assign(store, { readsAnalysed: false, heldLinks });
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
      .filter((path) => !reads.getFile(store, path)),
    [changed],
  );
  // A parse too long for the finished graph to take over all its pages.
  const { file: last } = files.at(-1);
  const diagnostics = [{ message: "long ".repeat(100_000) }];
  const long = { ...last.result, diagnostics };
  const parses = files.map(({ file }) =>
    file === last ? { ...last, result: long } : file,
  );
  parsed.writeParsedFile(store, parses.at(-1));
  parsed.finishParsedFiles(store);
  contexts.writeContexts(store, contextFiles);
  numbered.commitWrites(store);
  // Until the finish, every read answers as the store in use does from files
  // that nothing has analysed.
  const syntax = openSqliteGraphStore(join(root, "syntax.sqlite"), projectId);
  for (const file of parses) graphStorage(syntax).replaceFile(file);
  graphStorage(syntax).replaceContexts(contextFiles);
  refreshRollup(syntax.db);
  graphStorage(syntax).close();
  const unanalysed = openGraphReads(join(root, "syntax.sqlite"));
  const early = openGraphReads(graph);
  assert.equal(early.atSyntaxLevel(), true);
  const units = stored.reads.links().flatMap((link) => link.libraries ?? []);
  assert.ok(units.length);
  assertSameReads(
    unanalysed,
    early,
    units.map(({ unit }) => unit),
  );
  unanalysed.close();
  early.close();
  for (const { file, parseFailed } of files.slice(1))
    analysed.writeAnalysedFile(store, file, parseFailed);
  // A write that fails is undone with those that share its transaction.
  numbered.commitWrites(store);
  assert.throws(() => run.finishFirstIndex(store), /has not been analysed/);
  analysed.writeAnalysedFile(store, files[0].file, files[0].parseFailed);
  analysed.finishAnalysedFiles(store);
  // The run's own links are not all in the graph yet, and it says so.
  assert.throws(() => reads.links(store), /not all written/);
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
  assert.equal(changedData(), 1);
  numbered.commitWrites(store);

  // Decided links are not shown before the finish, those to a library too.
  for (const { unit, ecosystem } of units) {
    assert.equal(reads.libraryUseCount(reader, unit), 0);
    assert.equal(reads.hasLibraryUnit(reader, unit, ecosystem), false);
  }
  // A read begun before the finish goes on with the parsed files. Without a
  // write-ahead log the finish would wait for it.
  const rollup = reads.currentRollup(reader);
  const before = {
    counts: [...folderLinkCounts(rollup, "")],
    tiers: [...reads.nameTiers(reader, "a", 5, "")],
  };
  const counts = folderLinkCounts(rollup, "");
  const tiers = reads.nameTiers(reader, "a", 5, "");
  const begun = store.writeAheadLog && {
    counts: [counts.next().value],
    tiers: [tiers.next().value],
  };
  assert.ok(reads.getFile(reader, changed));
  // Stopped just before it gives the parsed files' pages back.
  const { exec } = store.db;
  store.db.exec = (sql) => {
    if (sql.includes("incremental_vacuum")) throw Error("stopped");
    return exec.call(store.db, sql);
  };
  assert.throws(() => run.finishFirstIndex(store), /stopped/);
  if (store.writeAheadLog) {
    assert.ok(reads.getFile(reader, changed));
    // They share the state they began in, whichever ends first.
    begun.counts.push(...counts);
    begun.tiers.push(...tiers);
    assert.deepEqual(begun, before);
  }
  assert.equal(run.isFinished(reader), true);
  // The same rollup reads the finished graph now.
  assert.deepEqual(
    folderChildren(rollup, "", 20, { offset: 0 }),
    folderChildren(stored.reads.currentRollup(), "", 20, { offset: 0 }),
  );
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

  // Every read, of the finished graph.
  const finished = openGraphReads(graph);
  assert.equal(finished.atSyntaxLevel(), false);
  assertSameReads(stored, finished);
  const [half] = finished.reads
    .findSymbols()
    .filter(({ name }) => !name.isWellFormed());
  if (half)
    assert.deepEqual([...finished.reads.nameTiers(half.name, 5, "")][0], [
      half.id,
    ]);
  finished.close();
  stored.close();

  // The project changes: a declaration before others and a note, a file
  // removed, one renamed with its use, one added and one that breaks.
  const edits = {
    "a/a.go": SOURCES["a/a.go"]
      .replace("type Shape", "func First() {}\n\n// Shape is new.\ntype Shape")
      .replace("// Shape has an area.\n", ""),
    "b/b.go": undefined,
    "web/one.ts": undefined,
    "web/uno.ts": SOURCES["web/one.ts"],
    "web/two.ts": SOURCES["web/two.ts"].replace("./one", "./uno"),
    "c/c.go": SOURCES["b/b.go"].replaceAll("b", "c"),
    "src/lib.rs": "pub fn {{{\n",
  };
  for (const [path, text] of Object.entries(edits)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    if (text === undefined) rmSync(join(root, path));
    else writeFileSync(join(root, path), text);
  }
  const later = openSqliteGraphStore(inUse);
  await indexProject(root, await discoverLanguages(), graphStorage(later));
  const laterContexts = graphStorage(later).contexts();
  graphStorage(later).close();
  const expected = openGraphReads(inUse);
  const now = recordedFiles(expected);

  const open = () => numbered.openNumberedStore(graph, projectId);
  let editing = open();
  const value = (sql) => Object.values(editing.db.prepare(sql).get() ?? {})[0];
  const mark = () =>
    value("SELECT value FROM graph_meta WHERE key='index-run'");
  editing.db.exec("INSERT INTO graph_meta VALUES ('command-complete','x')");
  const seen = run.runSequence(editing);
  // The files changed after the run read them: a graph that was complete is
  // left as it was, and no run is left to take over from.
  editing.verify = () => false;
  assert.equal(run.claimEdits(editing, seen), false);
  assert.throws(() => edited.removeFile(editing, "b/b.go"), {
    message: /project changed after/,
  });
  assert.equal(mark(), undefined);
  assert.ok(reads.hasFile(editing, "b/b.go"));
  // Nor does a run get the graph that read it before that claim.
  assert.throws(() => run.claimEdits(editing, seen), {
    name: "GraphIndexTakenOver",
  });

  const applyEdits = () => {
    contexts.writeContexts(editing, laterContexts);
    for (const { path } of reads.fileSummaries(editing))
      if (!now.some(({ file }) => file.path === path))
        edited.removeFile(editing, path);
    for (const { file, parseFailed } of now)
      edited.replaceFile(editing, file, parseFailed);
    // Links to what is gone are open before anything is decided again.
    const dangling = `SELECT count(*) FROM link WHERE target NOT IN (SELECT id FROM symbol)`;
    assert.equal(value(dangling), 0);
    for (const { file, decided, added } of now)
      decisions.writeDecisions(editing, file.path, decided, added);
  };
  const numbersOf = () =>
    ["Shape", "Cat"].map((name) =>
      value(`SELECT min(id) FROM symbol WHERE name='${name}'`),
    );
  const numbers = numbersOf();
  assert.equal(run.claimEdits(editing, run.runSequence(editing)), false);
  // A write that failed after one that was kept leaves the mark, also when
  // that one only took the last context file away.
  contexts.writeContexts(editing, []);
  numbered.commitWrites(editing);
  assert.throws(() => edited.replaceFile(editing, { path: "/" }));
  assert.ok(mark());
  applyEdits();
  numbered.commitWrites(editing);
  // Stopped before its finish, it leaves its mark: the next run writes every
  // file again, and finds every row as it is to be.
  numbered.closeNumberedStore(editing);
  editing = open();
  // Also when that run stops at its first write.
  for (let stopped = 0; stopped < 2; stopped++) {
    assert.ok(mark());
    assert.equal(run.claimEdits(editing, run.runSequence(editing)), true);
    if (!stopped)
      assert.throws(() => edited.replaceFile(editing, { path: "/" }));
  }
  const rowsWritten = () => value("SELECT total_changes()");
  const written = rowsWritten();
  applyEdits();
  assert.equal(rowsWritten(), written);
  run.finishEdits(editing, new Map([["go", "all"]]));
  assert.equal(mark(), undefined);
  assert.equal(readCompletedAnalysis(editing.db).get("go"), "all");
  assert.deepEqual(numbersOf(), numbers);
  numbered.closeNumberedStore(editing);

  const fresh = join(root, "fresh.sqlite");
  writeNumbered(expected, fresh);
  assert.deepEqual(numberedDifferences(graph, fresh), []);
  const after = openGraphReads(graph);
  assertSameReads(expected, after);
  after.close();

  // The indexer itself, first stopped with its early files written.
  const registry = await discoverLanguages();
  const own = join(root, "own.sqlite");
  let direct = numbered.openNumberedStore(own, projectId);
  const work = (name) => graphWork.counts[name] ?? 0;
  const asText = work("index.stagedAsText");
  const index = (changes, options) =>
    indexProject(
      root,
      registry,
      { ...numberedStorage(direct), ...changes },
      { signal: new AbortController().signal, ...options },
    );
  const stop = () => {
    throw Error("stopped");
  };
  await assert.rejects(index({ finishFiles: stop }), /stopped/);
  // It handed every file on as it was parsed; the next run stages them all as
  // text, as a project past the limit does, and has the same graph.
  assert.equal(work("index.stagedAsText"), asText);
  assert.ok(work("analyze.rust.atHand") > 0);
  // Its analysis made each file's own links at its turn, and so does the
  // next one, in a thread that asks for them.
  const byTurn = work("analyze.rust.byTurn");
  assert.ok(byTurn > 0);
  numbered.closeNumberedStore(direct);
  direct = numbered.openNumberedStore(own, projectId);
  const changesOf = ({ db }) =>
    db.prepare("SELECT total_changes() AS n").get().n;
  const answers = () => {
    const open = openGraphReads(own);
    const { files, unresolved } = open.reads.counts();
    const syntax = open.atSyntaxLevel();
    open.close();
    return { files, unresolved: unresolved > 0, syntax };
  };
  // A file that does not parse waits for the analysis, which says why.
  const parsing = now.filter(({ file }) => file.result.status !== "failed");
  const syntaxOnly = {
    files: parsing.length,
    unresolved: true,
    syntax: true,
  };
  assert.deepEqual(answers(), syntaxOnly);
  // The next run keeps the early files and is told of no file before its own.
  direct.db.exec(
    `CREATE TEMP TRIGGER kept BEFORE INSERT ON main.parsed_file BEGIN SELECT RAISE(FAIL,'parsed again'); END`,
  );
  const linkWrites = () =>
    ["Inserted", "Updated"].map((how) => work(`store.linkRows${how}`));
  const [inserted, updated] = linkWrites();
  const linked = work("store.filesWrittenLinked");
  const first = await index({}, { heldFactsBytes: 0 });
  // Each link is written once, with what it points to: Go's with their file.
  assert.deepEqual(linkWrites(), [inserted + first.links, updated]);
  const goFiles = parsing.filter(({ file }) => file.module === "go").length;
  assert.equal(work("store.filesWrittenLinked"), linked + goFiles);
  assert.ok(work("index.stagedAsText") - asText > now.length);
  assert.equal(work("analyze.rust.byTurn"), byTurn + 1);
  assert.deepEqual(first.analysisErrors, []);
  assert.deepEqual(first.resolutionErrors, []);
  assert.equal(first.indexed, now.length);
  assert.deepEqual(numberedDifferences(own, fresh), []);
  const whole = openGraphReads(own);
  assert.equal(whole.atSyntaxLevel(), false);
  assertSameReads(expected, whole);
  // Also in the order of their fields, which an index compares.
  const addedLinks = ({ reads }) =>
    reads
      .links()
      .filter(({ origin }) => origin === "analysis")
      .map((link) => JSON.stringify(link));
  assert.ok(addedLinks(expected).length);
  assert.deepEqual(addedLinks(whole), addedLinks(expected));
  whole.close();
  expected.close();

  const completion = { inventory: [], files: [], contexts: [] };
  const complete = (store) =>
    indexRun.completeGraphCommandState(store, completion);
  // One language fails: the graph is what there is, marked for the next run.
  const partly = join(root, "partly.sqlite");
  const some = numbered.openNumberedStore(partly, projectId);
  const failing = registry.modules.map((module) =>
    module.id === "go" ? { ...module, analyze: stop } : module,
  );
  const checks = work("store.resultsChecked");
  const failed = await indexProject(
    root,
    { ...registry, modules: failing },
    numberedStorage(some),
  );
  assert.equal(failed.analysisErrors.length, 1);
  // A result checked after its analysis is not checked again as it is written;
  // what is put in its place is, and a file that was not analysed.
  const unread = now.length - parsing.length;
  assert.equal(work("store.resultsChecked") - checks, unread + goFiles);
  assert.equal(run.isFinished(some), true);
  assert.equal(numberedStorage(some).unfinishedIndexRun(), true);
  assert.equal(complete(some), false);
  await indexProject(root, registry, numberedStorage(some));
  // Its files were stored, so their links came after them: the same graph.
  assert.equal(work("store.filesWrittenLinked"), linked + goFiles);
  assert.equal(numberedStorage(some).unfinishedIndexRun(), false);
  numbered.closeNumberedStore(some);
  assert.deepEqual(numberedDifferences(partly, own), []);

  assert.equal(complete(direct), true);
  assert.deepEqual(graphCommandState(direct), completion);
  // A run that finds nothing changed writes nothing, its completion included.
  const quiet = changesOf(direct);
  assert.equal((await index()).unchanged, now.length);
  assert.equal(complete(direct), true);
  assert.equal(changesOf(direct), quiet);

  // The first commit of an edit fails: the graph is given back unmarked.
  rmSync(join(root, "c/c.go"));
  const { exec: commitOrFail } = direct.db;
  let commits = 0;
  direct.db.exec = (sql) => {
    if (sql === "COMMIT" && ++commits === 2) throw Error("disk full");
    return commitOrFail.call(direct.db, sql);
  };
  await assert.rejects(index(), /disk full/);
  delete direct.db.exec;
  assert.equal(graphCommandState(direct), null);
  assert.equal(numberedStorage(direct).unfinishedIndexRun(), false);

  // The project as it was at first. Meanwhile another run takes the graph.
  for (const [path, text] of Object.entries(SOURCES))
    writeFileSync(join(root, path), text);
  rmSync(join(root, "web/uno.ts"));
  assert.equal((await index()).removed, 2);
  const other = numbered.openNumberedStore(own, projectId);
  assert.equal(indexRun.beginIndexRun(other), false);
  indexRun.claimIndexRun(other);
  assert.equal(complete(direct), false);
  numbered.closeNumberedStore(other);
  // Its mark makes the next run write every file again, to the same rows.
  const taken = changesOf(direct);
  assert.equal((await index()).indexed, Object.keys(SOURCES).length - 2);
  assert.ok(changesOf(direct) - taken < 20);
  numbered.closeNumberedStore(direct);
  const again = openSqliteGraphStore(inUse);
  await indexProject(root, registry, graphStorage(again));
  graphStorage(again).close();
  const [today, byNumber] = [inUse, own].map((path) => openGraphReads(path));
  assertSameReads(today, byNumber);
  today.close();
  byNumber.close();
});
