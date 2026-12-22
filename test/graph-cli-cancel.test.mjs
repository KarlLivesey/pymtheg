// SPDX-License-Identifier: MIT
// C-50: a CLI graph run stuck inside a language module's synchronous
// analysis is ended by an abort (SIGINT/SIGTERM/SIGHUP/SIGQUIT in the CLI),
// because the command runs in a worker that the coordinator terminates. The
// worker that cannot finish signals, through shared memory, that it is where
// the scenario needs it before the abort; no wait decides an outcome.
//
// Each cancellation scenario runs in a child process
// (graph-cli-cancel-scenario.mjs), so a regression that leaves a worker or a
// process running fails the test instead of hanging the run: the child's
// process group is killed after a few minutes, and any child process it
// reported is killed too. That bound only turns a hang into a failure.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  OWNER_VARIABLE,
  killMarked,
  killReported,
  ownerToken,
} from "./owned-processes.ts";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Runs a scenario in its own process group; its JSON facts, or a failure. */
async function scenario(name) {
  const scratch = await mkdtemp(join(tmpdir(), `pymtheg-cli-${name}-`));
  const owner = ownerToken();
  const child = spawn(
    process.execPath,
    [
      // Keeps a Rust analysis worker busy where the scenario asks for it.
      "--import",
      new URL("./fixtures/graph-rust/busy-phase.mjs", import.meta.url).href,
      fileURLToPath(
        new URL("./graph-cli-cancel-scenario.mjs", import.meta.url),
      ),
      name,
      scratch,
    ],
    {
      detached: true,
      stdio: ["ignore", "pipe", "inherit"],
      // Inherited by every process the scenario starts (killMarked).
      env: { ...process.env, [OWNER_VARIABLE]: owner },
    },
  );
  let out = "";
  child.stdout.on("data", (chunk) => (out += chunk));
  try {
    await new Promise((resolve) => child.on("exit", resolve));
  } finally {
    // Sol review: whatever the scenario printed, nothing it started is left
    // running, before any output is parsed (a partial line once threw
    // first). Only processes this test started are killed: each carries the
    // scenario's scratch path on its command line (test/owned-processes.ts);
    // the pids are read from the raw output, and each must also carry this
    // test's owner token (third Sol review).
    for (const [, pid] of out.matchAll(/"pid":(\d+)/g))
      killReported(Number(pid), scratch, owner);
    // Sol review: and every process that carries the scratch path (each
    // fixture's socket is in it), reported or not.
    killMarked(scratch, owner);
    await rm(scratch, { recursive: true, force: true });
  }
  const facts = out
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  return Object.assign({}, ...facts.filter((f) => !f.pid));
}

// Each scenario aborts a run that cannot finish on its own: a module stuck
// in synchronous work; a module that started a child process and a
// grandchild (each holds the scenario's socket open until it dies); and a
// module awaiting a promise that only cleans up its run folder when its
// abort signal fires.
for (const [name, what, check] of [
  [
    "stuck",
    "ends a run stuck inside a module call, and the next index repairs the store to a cold index's rows",
    (facts) => {
      assert.equal(facts.status, "ok");
      assert.equal(facts.same, true);
    },
  ],
  [
    "child",
    "inside a module call kills the child processes the worker started",
    (facts) => assert.equal(facts.closed, 2),
  ],
  [
    "cleanup",
    "while a module's promise is awaited reaches the module, which cleans up before the run answers",
    (facts) => assert.equal(facts.folderLeft, false),
  ],
  [
    "ts-children",
    "during a TypeScript analysis spread over worker processes, beside a Rust one, ends them all",
    (facts) => assert.equal(facts.childEnded, true),
  ],
  [
    "compiler",
    "while a native compiler process answers ends it; so do this process's death and a crash, which fails only the file that caused it",
    (facts) => {
      assert.deepEqual(facts.types, ["/a.ts string[]", "/b.ts any[]"]);
      assert.deepEqual(facts.failed, ["/deep.ts"]);
      assert.deepEqual([...new Set(facts.rounds)], [2]);
      assert.equal(facts.tooLittleMemory, true);
      assert.equal(facts.killed, "Error false");
      assert.equal(facts.garbled, "unreadable true");
      assert.equal(facts.compared, 0, facts.table);
      // Lost: the member call and the name taken out of the object.
      assert.match(facts.table, /calls of a member +│ 0 +│ 0 +│ 1 /);
      assert.match(facts.table, /calls of a name +│ 4 +│ 0 +│ 1 /);
      assert.equal(facts.orphanEnded, true);
      assert.equal(facts.allEnded, true);
    },
  ],
])
  test(`an abort ${what}`, async () => {
    const facts = await scenario(name);
    assert.equal(facts.rejected, "AbortError");
    check(facts);
  });
