// SPDX-License-Identifier: MIT
// Classifying and recording one step's result.

import { appendFileSync } from "node:fs";
import { TOOLCHAIN_PROGRAM, wordingHits } from "./wording.ts";
import {
  CHECKOUTS,
  NODE_VERSION,
  RESULTS,
  phase,
  scenario,
} from "./driver-env.ts";
import {
  dependencyFetchCalls,
  readTraces,
  resetTraces,
  run,
} from "./driver-process.ts";

// ---------------------------------------------------------------- output rules

/** Node's own process warnings, with or without a code: `(node:12) [DEP0040] DeprecationWarning: …`. */
const NODE_WARNING = /^\(node:\d+\) (?:\[[A-Z0-9_]+\] )?\w*Warning: /;
const TRACE_HINT =
  /^\(Use `node --trace-(?:warnings|deprecation) \.\.\.` to show where the warning was created\)$/;
/**
 * The known warning gaps, one entry per chunk still in flight, e.g.
 * `{ chunk: "R1-H", versions: /^v24\.0\./, warning: /ExperimentalWarning: SQLite/ }`. Empty is
 * the normal state: any Node warning then fails, and with no other gap the
 * harness exits 0. (R1-H's entry was deleted when PR 45 merged.)
 */
const KNOWN_WARNING_GAPS = [];
const STACK_LINE = /^\s+at .+:\d+:\d+\)?$/;
const ERROR_LINE = /^\s*\w*Error: /;
const UNHANDLED = /\bunhandled\b|\buncaught\b/i;

function nodeWarnings(stderr) {
  return stderr
    .split("\n")
    .filter((l) => NODE_WARNING.test(l) || TRACE_HINT.test(l));
}
/** The chunk whose known gap covers exactly these warning lines on this Node version, or null. */
function knownWarningGap(lines) {
  const gap = KNOWN_WARNING_GAPS.find(
    (g) =>
      g.versions.test(NODE_VERSION) &&
      lines.some((l) => g.warning.test(l)) &&
      lines.every((l) => g.warning.test(l) || TRACE_HINT.test(l)),
  );
  return gap?.chunk ?? null;
}

/** Internal-error signs: stack frames, `XError: ` lines not expected by the step, unhandled/uncaught rejections. */
/** Each stdout line that is a JSON document (e.g. every raw MCP JSON-RPC answer, with its text and structured content). */
function stdoutJsonLines(stdout) {
  const out = [];
  for (const line of stdout.split("\n")) {
    if (!/^\s*[{[]/.test(line)) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // Not a JSON line; skip it.
    }
  }
  return out;
}

/** Every string value nested in a parsed JSON value; strings that are themselves JSON are expanded too. */
function jsonStrings(value, out = [], depth = 0) {
  if (depth > 40 || value === null || value === undefined) return out;
  if (typeof value === "string") {
    out.push(value);
    if (/^\s*[{[]/.test(value) && value.length < 8_000_000) {
      try {
        jsonStrings(JSON.parse(value), out, depth + 1);
      } catch {
        // Not JSON; the string itself is already recorded.
      }
    }
  } else if (typeof value === "object")
    for (const v of Object.values(value)) jsonStrings(v, out, depth + 1);
  return out;
}

function internalErrors(text, allowedErrorLines = []) {
  const found = [];
  for (const line of text.split("\n")) {
    if (STACK_LINE.test(line))
      found.push(`stack frame: ${line.trim().slice(0, 140)}`);
    else if (ERROR_LINE.test(line) && !allowedErrorLines.includes(line.trim()))
      found.push(`error line: ${line.trim().slice(0, 140)}`);
    else if (UNHANDLED.test(line))
      found.push(`unhandled: ${line.trim().slice(0, 140)}`);
    if (found.length >= 3) break;
  }
  return found;
}

export function excerpt(text, max = 360) {
  const t = String(text).replace(/\s+\n/g, "\n").trim();
  return t.length <= max ? t : t.slice(0, max / 2) + " … " + t.slice(-max / 2);
}

export function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    try {
      return JSON.parse(String(text).trim().split("\n").pop());
    } catch {
      return null;
    }
  }
}

// ---------------------------------------------------------------- recording

/** A note or fingerprint must never crash the run; a broken one reads as such. */
function safe(fn, r) {
  if (!fn) return undefined;
  try {
    return fn(r);
  } catch (e) {
    return `(note unavailable: ${e.message})`;
  }
}

/**
 * Classify one step. Statuses:
 *  pass          every expectation met; no backend or unrequested toolchain
 *                process; no Java/Quint/TLC wording; no Node process warning;
 *                no stack frame, unexpected `XError:` line or unhandled rejection
 *  expected-fail the step must fail (a broken design, a changed link) and
 *                failed exactly as specified
 *  known-gap     the ONLY problem is the expectation failure, and the step's own
 *                gap matcher recognises the exact output that chunk will change;
 *                or a warning listed in KNOWN_WARNING_GAPS (empty today) and nothing else
 *  fail          anything else, including a crash, an unexpected exit code or
 *                an exception inside the harness
 *  observed      report-only step (sizes, timings)
 * `harnessOutput: true` marks steps whose output is the harness's own (git,
 * find, du): only their expectation is judged.
 */
function record(def, r) {
  const problems = [];
  const text = [r.stdout ?? "", r.stderr ?? "", r.extraText ?? ""].join("\n");
  // JSON keeps a stack trace on one line with escaped newlines: check every
  // string value of the parsed output (CLI --json, MCP structuredContent and
  // text content) as text too.
  const scanned = [
    text,
    ...jsonStrings(r.json),
    ...stdoutJsonLines(r.stdout ?? "").flatMap((v) => jsonStrings(v)),
  ].join("\n");
  if (r.harnessError)
    problems.push({ kind: "harness", reason: r.harnessError });
  const expectation = def.expect ? safe(def.expect, r) : null;
  if (expectation) problems.push({ kind: "expect", reason: expectation });
  if (!def.harnessOutput) {
    const words = def.skipWording ? [] : wordingHits(scanned);
    if (words.length)
      problems.push({
        kind: "wording",
        reason: `mentions Java/Quint/TLC: ${words[0]}`,
      });
    const internal = def.skipWording
      ? []
      : internalErrors(scanned, def.allowedErrorLines ?? []);
    if (internal.length)
      problems.push({
        kind: "internal",
        reason: `internal error output: ${internal.join("; ")}`,
      });
    const warnings = def.skipWarnings ? [] : nodeWarnings(r.stderr ?? "");
    if (warnings.length)
      problems.push({
        kind: "node-warning",
        reason: `Node warning: ${warnings.join(" / ").slice(0, 300)}`,
        gapChunk: knownWarningGap(warnings),
      });
  }
  const fetch = dependencyFetchCalls(r.calls ?? [], CHECKOUTS);
  const processes = (r.calls ?? []).filter((c) => !fetch.has(c));
  for (const call of processes) {
    if (
      TOOLCHAIN_PROGRAM.test(call.tool) &&
      (def.allowToolchain ?? []).includes(call.tool)
    )
      continue;
    problems.push({
      kind: "process",
      reason: `started ${call.tool} (${call.detail})`,
    });
  }

  let status, reason, chunk;
  const gapOf = (p) => {
    if (p.kind === "node-warning" && p.gapChunk) return p.gapChunk;
    if (p.kind === "expect" && def.gap && safe(def.gap.when, r) === true)
      return def.gap.chunk;
    return null;
  };
  if (def.observe) {
    status = "observed";
    reason = problems.length
      ? "problems: " + problems.map((p) => p.reason).join(" | ")
      : (safe(def.note, r) ?? "ok");
  } else if (!problems.length) {
    status = def.expectFail ? "expected-fail" : "pass";
    reason =
      safe(def.note, r) ??
      (def.expectFail ? "failed exactly as specified" : "ok");
  } else if (problems.every(gapOf)) {
    status = "known-gap";
    chunk = [...new Set(problems.map(gapOf))].join(", ");
    reason = problems
      .map((p) =>
        p.kind === "expect" && def.gap
          ? `${def.gap.reason} (${p.reason})`
          : p.reason,
      )
      .join(" | ");
  } else {
    status = "fail";
    reason = problems.map((p) => p.reason).join(" | ");
  }
  const result = {
    scenario,
    step: def.id,
    command: def.display ?? (def.cmd ? def.cmd.join(" ") : def.id),
    network: phase === "install",
    required: !def.observe && def.required !== false,
    exitCode: r.exitCode ?? null,
    status,
    reason: String(reason),
    ...(chunk ? { chunk } : {}),
    outputBytes: Buffer.byteLength(text) - 2,
    durationMs: r.durationMs === undefined ? null : Math.round(r.durationMs),
    ...(r.peakRssKiB ? { peakRssKiB: r.peakRssKiB } : {}),
    ...(r.timedOut ? { timedOut: true } : {}),
    ...(processes.length ? { processes: processes.map((c) => c.detail) } : {}),
    ...(fetch.size ? { dependencyFetch: [...fetch].map((c) => c.detail) } : {}),
    excerpt: excerpt(text),
    ...(def.fingerprint ? { fingerprint: safe(def.fingerprint, r) } : {}),
    ...(def.observation ? { observation: safe(def.observation, r) } : {}),
  };
  appendFileSync(RESULTS, JSON.stringify(result) + "\n");
  process.stdout.write(
    `${status.padEnd(13)} ${scenario}/${def.id}: ${result.reason.slice(0, 220)}\n`,
  );
  return result;
}

export async function step(def) {
  resetTraces();
  let r;
  try {
    r = def.run ? await def.run() : await run(def.cmd, { cwd: def.cwd });
  } catch (e) {
    r = {
      exitCode: null,
      stdout: "",
      stderr: "",
      harnessError: `harness error: ${e?.stack ?? e}`,
    };
  }
  r.stdout ??= "";
  r.stderr ??= "";
  ({ calls: r.calls, spawns: r.spawns } = readTraces());
  r.json = r.json ?? parseJson(r.stdout);
  return record(def, r);
}
