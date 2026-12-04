// SPDX-License-Identifier: MIT
// C-50 review: a stop has one outcome. An index fully written before the
// stop took effect is complete: exit 0, the stop reported on stderr, and
// status complete. Otherwise no completion line, exit 130, and status
// incomplete. The
// real CLI runs with a preload (test/fixtures/graph-cli/stop-points.mjs)
// that stops it where each case needs, until the signal's handshake.
import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  SAFETY_BOUND_MS,
  bounded,
  closing,
  endChild,
} from "./owned-processes.mjs";

const cli = fileURLToPath(new URL("../dist/cli/main.js", import.meta.url));
const preload = new URL("./fixtures/graph-cli/stop-points.mjs", import.meta.url)
  .href;
// C-50 review: every process a test starts has a bound (a run that never
// exits fails) and is killed in the test's clean-up, whatever it found.
const limit = { timeout: SAFETY_BOUND_MS, killSignal: "SIGKILL" };
const execBounded = (args) =>
  promisify(execFile)(process.execPath, args, limit);

async function project(t) {
  const root = await mkdtemp(join(tmpdir(), "pym-cli-stop-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "src"));
  await writeFile(
    join(root, "src", "a.ts"),
    "export function start(n: number): number {\n  return n + 1;\n}\n",
  );
  return root;
}
const status = (root) =>
  JSON.parse(
    spawnSync(
      process.execPath,
      [cli, "graph", "status", "--root", root, "--json"],
      { encoding: "utf8", ...limit },
    ).stdout,
  ).sync.complete;

/** Runs the CLI, sends SIGINT on `ready`, then calls `after` (if any). */
async function interrupted(args, env, ready, after) {
  const child = spawn(process.execPath, ["--import", preload, cli, ...args], {
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const closed = closing(child, "the CLI to exit");
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (text) => (stdout += text));
  let seen = false;
  createInterface({ input: child.stderr }).on("line", async (line) => {
    stderr += line + "\n";
    if (line !== ready || seen) return;
    seen = true;
    child.kill("SIGINT");
    await after?.();
  });
  try {
    const [code] = await closed.wait();
    assert.ok(seen, `the stop point was reached: ${stderr}`);
    return { code, stdout, stderr };
  } finally {
    endChild(child);
  }
}

// A stop has one outcome: after the completion write, the index is
// complete (exit 0, the stop reported); before it, there is no completion
// (exit 130, status incomplete).
for (const [point, code, complete] of [
  ["after-completion", 0, true],
  ["after-metadata", 130, false],
])
  test(`a stop at ${point}: exit ${code}, status ${complete ? "complete" : "incomplete"}`, async (t) => {
    const root = await project(t);
    const run = await interrupted(
      ["graph", "index", "--root", root],
      { PYM_TEST_STOP_POINT: point },
      `stop point ${point}`,
    );
    assert.equal(run.code, code, run.stderr);
    if (complete)
      assert.match(run.stderr, /the stop arrived after the index was complete/);
    else assert.doesNotMatch(run.stderr, /^graph complete/m);
    assert.equal(status(root), complete);
  });

// Sol and Opus reviews: the drain. A large answer, a reader that holds
// back, and the preload's "drain started" line, said when the CLI begins
// to drain its output after the command has finished: the test acts on
// that line, so what it does lands in the drain.
async function largeAnswer(t) {
  const root = await project(t);
  const functions = Array.from(
    { length: 4000 },
    (_, i) =>
      `export function function_with_a_long_descriptive_name_${i}(n: number): number { return n + ${i}; }\n`,
  ).join("");
  await writeFile(join(root, "src", "big.ts"), functions);
  await execBounded([cli, "graph", "index", "--root", root]);
  const child = spawn(
    process.execPath,
    [
      "--import",
      preload,
      cli,
      "graph",
      "file",
      "src/big.ts",
      "--no-sync",
      "--json",
      "--root",
      root,
    ],
    {
      env: {
        ...process.env,
        PYM_TEST_SAY_DRAIN: "1",
        PYM_TEST_SAY_SIGNAL: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  t.after(() => endChild(child));
  const closed = closing(child, "the CLI to exit");
  // The reader holds back: nothing reads stdout until the test says.
  child.stdout.pause();
  let stderr = "";
  const lines = [];
  const waiters = [];
  const heard = (line) => {
    lines.push(line);
    for (const waiter of [...waiters])
      if (waiter.line === line) {
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve();
      }
  };
  // Resolves once the CLI has said `line` (bounded).
  const said = (line) =>
    bounded(
      lines.includes(line)
        ? Promise.resolve()
        : new Promise((resolve) => waiters.push({ line, resolve })),
      `the CLI to say "${line}"`,
      () => endChild(child),
    );
  // Second Sol review: a CLI that ends without draining (the drain
  // removed) fails the test at once, and the wait has a bound besides.
  const announced = new Promise((resolve, reject) => {
    createInterface({ input: child.stderr }).on("line", (line) => {
      stderr += line + "\n";
      heard(line);
      if (line === "drain started") resolve();
      // Removed before any drain began: the CLI did not drain.
      if (line === "handlers removed")
        reject(
          Error(`the CLI removed its handlers without draining: ${stderr}`),
        );
    });
    child.once("exit", () =>
      reject(Error(`the CLI ended before its drain began: ${stderr}`)),
    );
  });
  announced.catch(() => {});
  const drain = bounded(announced, "the drain to begin", () => endChild(child));
  return { root, child, closed, drain, said, stderr: () => stderr };
}

// decisions.md, C-50: no CLI graph run that only SIGKILL can stop, also
// while its output drains to a reader that never reads.
test("the CLI can always be stopped: a second signal while its output drains to a reader that never reads ends it with 130", async (t) => {
  const { child, closed, drain, said } = await largeAnswer(t);
  await drain;
  child.kill("SIGTERM");
  // Opus review: two identical signals sent at once can arrive as one
  // (Linux merges a pending standard signal); the second is sent only once
  // the CLI took the first.
  await said("signal handled 1");
  child.kill("SIGTERM");
  const [code, signal] = await closed.wait();
  assert.deepEqual([code, signal], [130, null]);
});

// Opus review: a reader that closes early (`… | head -c 100`): the drain of
// stdout ends quietly, with no stack trace, and the command's own code.
test("a reader that closes during the drain: the command's own exit code, no error on stderr", async (t) => {
  const { child, closed, drain, stderr } = await largeAnswer(t);
  await drain;
  child.stdout.destroy();
  const [code, signal] = await closed.wait();
  assert.deepEqual([code, signal], [0, null], stderr());
  assert.doesNotMatch(stderr(), /EPIPE|Error/);
});
