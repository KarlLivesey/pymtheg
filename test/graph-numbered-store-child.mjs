// SPDX-License-Identifier: MIT
// Child process for test/graph-numbered-store.test.mjs: takes a graph stored
// by number from the parent's run, indexes it part of the way, and waits to
// be killed with a transaction open. It says over IPC when it waits for the
// parent's transaction, when it has the store, and when to kill it.
// usage: node graph-numbered-store-child.mjs <graph> <recorded files.json>
import { readFileSync, writeSync } from "node:fs";
import * as analysed from "../dist/graph/numbered/analysed.js";
import * as decisions from "../dist/graph/numbered/decisions.js";
import * as parsed from "../dist/graph/numbered/parsed.js";
import * as run from "../dist/graph/numbered/run.js";
import * as numbered from "../dist/graph/numbered/store.js";
import { waitForWriteLocks } from "../dist/storage/write-lock.js";

const [graph, recorded] = process.argv.slice(2);
const files = JSON.parse(readFileSync(recorded, "utf8"));
// Synchronously: the claim below blocks this thread while it waits.
const say = (state) =>
  writeSync(process.channel.fd, JSON.stringify({ state }) + "\n");
const sleep = new Int32Array(new SharedArrayBuffer(4));
let told = false;
waitForWriteLocks({
  check() {},
  pause(ms) {
    if (!told) say("waiting");
    told = true;
    Atomics.wait(sleep, 0, 0, ms);
  },
});

const store = numbered.openNumberedStore(graph);
run.claimFirstIndex(store);
say("claimed");
for (const { file } of files.slice(1)) parsed.writeParsedFile(store, file);
const removed = { ...files[1].file, path: "removed.go" };
parsed.writeParsedFile(store, removed);
parsed.finishParsedFiles(store);
for (const { file } of files) analysed.writeAnalysedFile(store, file);
analysed.finishAnalysedFiles(store);
numbered.commitWrites(store);
for (const { file, decided, added } of files)
  decisions.writeDecisions(store, file.path, decided, added);
say("writing");
process.on("message", () => {});
