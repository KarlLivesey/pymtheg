// SPDX-License-Identifier: MIT
import { browserJourneys } from "./test/files.ts";
import { journeyTimes } from "./test/journey-times.ts";
import { shards as balanced } from "./test/shard.ts";
import { browserExecutable } from "../test/browser-launch.ts";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { resolve, basename, join } from "node:path";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
// --direct runs each journey as a plain child process, ended after a hang
// backstop; for disposable machines such as CI runners, which need no
// helper to stop what a journey leaves behind.
const direct = process.argv.includes("--direct");
const helper =
  process.env.PYM_HEADLESS_HELPER ?? "/home/user/.local/bin/pc-tools";
if (!direct && !existsSync(helper)) {
  console.error(
    "GUI checks require the configured bounded headless helper. See docs/studio.md.",
  );
  process.exit(2);
}
const engine = process.env.PYM_TEST_ENGINE ?? "chromium";
const configuredBrowser = browserExecutable(engine);
const files = browserJourneys();
const from = process.argv.indexOf("--from");
const start = from < 0 ? 0 : files.indexOf(process.argv[from + 1]);
if (start < 0) throw Error("Unknown GUI test passed to --from");
const countArg = process.argv.indexOf("--count");
const count = countArg < 0 ? files.length : Number(process.argv[countArg + 1]);
if (!Number.isSafeInteger(count) || count < 1 || count > files.length)
  throw Error("Choose a positive --count within the registered journey list.");
// --shard=k/n: for parallel CI jobs, shared out by how long each took when it
// was last measured (scripts/test/journey-times.ts), the longest first.
const shardArg = process.argv.find((arg) => arg.startsWith("--shard="));
const [shard, shards] = shardArg
  ? shardArg.slice("--shard=".length).split("/").map(Number)
  : [1, 1];
if (
  !Number.isSafeInteger(shard) ||
  !Number.isSafeInteger(shards) ||
  shards < 1 ||
  !(shard >= 1 && shard <= shards)
)
  throw Error("Choose --shard=k/n with 1 <= k <= n.");
const wanted = files.slice(start, start + count);
const selected = shardArg
  ? balanced(journeyTimes(wanted), shards)[shard - 1].files
  : wanted;
if (!selected.length) throw Error("No GUI journeys selected.");
const evidenceArg = process.argv.indexOf("--evidence-dir");
const evidenceRoot =
  evidenceArg < 0
    ? mkdtempSync(join(tmpdir(), "pymtheg-gui-run-"))
    : resolve(process.argv[evidenceArg + 1] ?? "");
mkdirSync(evidenceRoot, { recursive: true });
console.log(`GUI artifacts: ${evidenceRoot}`);
const maxOutput = 16 * 1024 * 1024;
const digest = (text) => createHash("sha256").update(text).digest("hex");
function fingerprint() {
  const result = {};
  function visit(path) {
    for (const item of readdirSync(path, { withFileTypes: true })) {
      const file = join(path, item.name);
      if (item.isDirectory()) visit(file);
      else if (item.isFile()) result[file] = digest(readFileSync(file));
    }
  }
  for (const path of ["src", "web/src", "dist", "dist-web", "test"])
    visit(path);
  for (const path of [
    "package.json",
    "package-lock.json",
    "scripts/gui-check.mjs",
    "scripts/test/files.ts",
  ])
    result[path] = digest(readFileSync(path));
  return result;
}
const manifest = fingerprint();
const manifestHash = digest(JSON.stringify(manifest));
writeFileSync(
  join(evidenceRoot, "candidate-manifest.json"),
  JSON.stringify(manifest, null, 2),
);
const record = {
  manifestHash,
  browserExecutable: configuredBrowser,
  browserEngine: engine,
  started: new Date().toISOString(),
  intended: selected,
  journeys: [],
  stableCandidate: null,
};
function publish() {
  const path = join(evidenceRoot, "journeys.json");
  writeFileSync(path + ".tmp", JSON.stringify(record, null, 2));
  renameSync(path + ".tmp", path);
}
publish();
/** Runs a journey; 300 s are a hang backstop only, it finishes in seconds. One
 * that does not is asked what it still has open (Node writes that down at the
 * signal, unless its main thread is busy or stands still) and what its threads
 * do, and has failed, however it ends then. The report names this machine: it
 * stays out of the evidence, and only what `openHandles` takes of it is said. */
async function runDirect(journey, env) {
  const own = mkdtempSync(join(tmpdir(), "pymtheg-gui-report-"));
  try {
    const child = spawn(
      process.execPath,
      [
        "--report-on-signal",
        "--report-signal=SIGUSR2",
        "--report-exclude-env",
        "--report-directory=" + own,
        "--report-filename=report.json",
        ...journey,
      ],
      { env, stdio: ["ignore", "pipe", "pipe"] },
    );
    const said = { stdout: "", stderr: "" };
    let threads, error;
    // What it left behind can hold its output open: not waited for long.
    const letGo = () => {
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const end = (why) => {
      error ??= Error(why);
      child.kill("SIGKILL");
      letGo();
    };
    for (const name of ["stdout", "stderr"])
      child[name].setEncoding("utf8").on("data", (text) => {
        said[name] += text;
        if (said[name].length > maxOutput) end("It wrote more than 16 MiB.");
      });
    const timers = [
      setTimeout(() => {
        error = Error("It had not ended after 300 s.");
        child.kill("SIGUSR2");
      }, 300_000),
      setTimeout(() => {
        threads = threadsOf(child.pid);
        end();
      }, 305_000),
    ];
    const ended = await new Promise((resolve) => {
      child.on("error", (failure) => resolve({ error: failure }));
      child.on("exit", () => {
        for (const timer of timers) clearTimeout(timer);
        timers.push(setTimeout(letGo, 5_000));
      });
      child.on("close", (status, signal) => resolve({ status, signal }));
    });
    for (const timer of timers) clearTimeout(timer);
    return {
      status: null,
      signal: null,
      ...said,
      ...ended,
      ...(error && { status: null, error }),
      ...(error && {
        open: `${openHandles(join(own, "report.json"))}\nIts threads:\n${threads ?? "It ended before they were looked at."}`,
      }),
    };
  } finally {
    rmSync(own, { recursive: true, force: true });
  }
}
/** Of each thread whether it runs (R) or waits (S), the time it took, and the
 * call it waits in, as Linux says it. A worker has the name of its file
 * (test/browser-journey.ts). */
function threadsOf(pid) {
  const said = (path) => {
    try {
      return readFileSync(path, "utf8").trim();
    } catch {
      return "?";
    }
  };
  const tasks = `/proc/${pid}/task`;
  if (!existsSync(tasks)) return "Not known here.";
  return readdirSync(tasks)
    .map((task) => {
      const one = `${tasks}/${task}`;
      const [state, ...rest] = said(`${one}/stat`)
        .split(") ")
        .at(-1)
        .split(" ");
      return `${said(`${one}/comm`)}: ${state}, ${rest[10]} ticks, ${said(`${one}/wchan`)}, call ${said(`${one}/syscall`).split(" ")[0]}`;
    })
    .join("\n");
}
/** What keeps a process from its end, by kind, port and bare file name: no
 * address and no path. It names no worker, `threadsOf` does. */
function openHandles(report) {
  try {
    const { libuv } = JSON.parse(readFileSync(report, "utf8"));
    return libuv
      .filter((h) => h.is_active && h.is_referenced)
      .map((h) =>
        [
          h.type,
          h.pid,
          h.filename && basename(h.filename),
          h.localEndpoint?.port,
          h.remoteEndpoint?.port,
        ]
          .filter(Boolean)
          .join(" "),
      )
      .join("\n");
  } catch {
    return "No report.";
  }
}
let failed = false;
for (const file of selected) {
  const started = new Date().toISOString();
  const environment = {
    // Each step with what it waits for: the last one says where it hung.
    DEBUG: "pw:api",
    GOMAXPROCS: "1",
    UV_THREADPOOL_SIZE: "1",
    PYM_TEST_ENGINE: engine,
    PYM_BROWSER_ENGINE: engine,
    ...(process.env.PLAYWRIGHT_HOST_PLATFORM_OVERRIDE
      ? {
          PLAYWRIGHT_HOST_PLATFORM_OVERRIDE:
            process.env.PLAYWRIGHT_HOST_PLATFORM_OVERRIDE,
        }
      : {}),
    PYM_BROWSER_EVIDENCE_DIR: evidenceRoot,
    ["PYM_" + engine.toUpperCase()]: configuredBrowser,
  };
  const journey = ["test/browser-journey.ts", file];
  const options = {
    encoding: "utf8",
    maxBuffer: maxOutput,
    env: { ...process.env, PYM_BROWSER_EVIDENCE_DIR: evidenceRoot },
  };
  const result = direct
    ? await runDirect(journey, { ...options.env, ...environment })
    : spawnSync(
        helper,
        [
          "headless",
          "--seconds",
          "60",
          "--",
          "env",
          ...Object.entries(environment).map(([k, v]) => `${k}=${v}`),
          process.execPath,
          ...journey,
        ],
        options,
      );
  // A failure may print Studio's address, which carries its session token.
  const output = ((result.stdout ?? "") + (result.stderr ?? "")).replace(
    /#token=[0-9a-f]+/g,
    "#token=…",
  );
  writeFileSync(join(evidenceRoot, basename(file) + ".log"), output);
  const steps = output.split("\n").filter((line) => line.includes(" pw:api "));
  process.stdout.write(
    output
      .split("\n")
      .filter((line) => !line.includes(" pw:api "))
      .join("\n"),
  );
  // Whether the page still answers is asked every few seconds: of a long wait
  // nothing else would be left.
  const asked = /page\.evaluate (started|succeeded)/;
  // A wait looks again each second and says the same: of that the last is
  // enough, or what it waits for would be cut off.
  const saysOf = (step) => step.replace(/^\S+ /, "");
  if (result.status !== 0)
    console.error(
      `Its last steps:\n${steps
        .filter((step) => !asked.test(step))
        .filter(
          (step, at, all) =>
            !all
              .slice(at + 1, at + 4)
              .some((later) => saysOf(later) === saysOf(step)),
        )
        .slice(-25)
        .join("\n")}`,
    );
  if (result.open) console.error(`What it still had open:\n${result.open}`);
  record.journeys.push({
    file,
    started,
    finished: new Date().toISOString(),
    exitCode: result.status,
    signal: result.signal,
    passed: !result.error && result.status === 0,
    error: result.error?.message ?? null,
    log: basename(file) + ".log",
  });
  const seconds = (Date.now() - Date.parse(started)) / 1000;
  console.log(`${seconds.toFixed(1)} s ${file}`);
  publish();
  if (result.status !== 0) {
    console.error(
      `GUI check ${file} did not complete successfully. The failed attempt and diagnostics are retained; this is not a passed check.`,
    );
    process.exitCode = result.status ?? 2;
    failed = true;
    break;
  }
}
record.stableCandidate = digest(JSON.stringify(fingerprint())) === manifestHash;
record.finished = new Date().toISOString();
publish();
if (!record.stableCandidate) {
  console.error(
    "Candidate files changed during GUI checking; results do not certify a single build.",
  );
  process.exitCode = 2;
}
if (!failed && record.stableCandidate)
  console.log(
    `All ${record.journeys.length} GUI journeys passed against the unchanged candidate ${manifestHash}.`,
  );
