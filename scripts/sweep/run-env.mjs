// SPDX-License-Identifier: MIT
// The sweep's process environment and its small process and file helpers.

import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { lstat, open, readFile, rename, writeFile } from "node:fs/promises";
import { stripVTControlCharacters } from "node:util";

export const version = "0.1.0";
export const languageExtensions = {
  typescript: /\.(?:ts|tsx|mts|cts)$/,
  go: /\.go$/,
  rust: /\.rs$/,
  javascript: /\.(?:js|jsx|mjs|cjs)$/,
};
export const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
export const environment = { ...process.env, LC_ALL: "C.UTF-8" };
delete environment.NODE_OPTIONS; // Measure the released CLI with Node's default heap.

// Exported for tests, which fetch a local fixture repository over file.
export const gitEnvironment = {
  ...environment,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_COUNT: "0",
  GIT_ALLOW_PROTOCOL: "https",
  GIT_TERMINAL_PROMPT: "0",
};
delete gitEnvironment.GIT_CONFIG_PARAMETERS;
delete gitEnvironment.GIT_DIR;
delete gitEnvironment.GIT_WORK_TREE;

export async function exists(path) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

export async function tail(path) {
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    const bytes = Buffer.alloc(Math.min(32_768, size));
    const { bytesRead } = await file.read(bytes, 0, bytes.length, size - bytes.length);
    return bytes.toString("utf8", 0, bytesRead);
  } finally {
    await file.close();
  }
}

export async function measured({ command, args, cwd, log, seconds, env = environment, foreground = false }) {
  const started = performance.now();
  const stdout = openSync(`${log}.out`, "w");
  const stderr = openSync(`${log}.err`, "w");
  let code, signal;
  try {
    [code, signal] = await new Promise((accept, reject) => {
      const child = spawn("/usr/bin/time", [
        "-q", "-f", "%M %U %S", "-o", `${log}.rss`, "timeout", ...(foreground ? ["--foreground"] : []),
        "--verbose", "--kill-after=10s",
        // GNU timeout reads 0 as no limit.
        `${Number.isFinite(seconds) ? Math.max(seconds, 0.001) : 0}s`, "prlimit", "--core=0:0", "--", command, ...args,
      ], { cwd, env, stdio: ["ignore", stdout, stderr] });
      child.once("error", reject);
      child.once("close", (exitCode, exitSignal) => accept([exitCode, exitSignal]));
    });
  } finally {
    closeSync(stdout);
    closeSync(stderr);
  }
  const wallSeconds = Math.round(performance.now() - started) / 1000;
  const [rss = "", user = "", system = ""] = (await readFile(`${log}.rss`, "utf8")).trim().split(/\s+/);
  const peakRssKiB = /^[1-9]\d*$/.test(rss) ? Number(rss) : null;
  return { code, ...(signal ? { signal } : {}), wallSeconds, peakRssKiB,
    ...(user && system && { cpuSeconds: Number(user) + Number(system) }) };
}

export function clean(raw, root, scratch) {
  const relative = stripVTControlCharacters(String(raw).replaceAll(`${root}/`, "").replaceAll(root, ".")
    .replaceAll(scratch, "$PYM_SCRATCH")
    .replaceAll(process.execPath, "node"))
    .replace(/0x[\da-f]{6,}/gi, "[address]")
    // C0 controls other than tab and line feed, and DEL.
    .replace(/[\p{Cc}--[\t\n\x80-\x9f]]/gv, "");
  return process.env.HOME ? relative.replaceAll(process.env.HOME, "~") : relative;
}

export function processFailure(result, stderr, errorMessage) {
  const lines = stderr.trimEnd().split("\n").filter(Boolean);
  const stderrTail = lines.slice(-6).map((line) => line.slice(0, 260));
  const lastProgress = lines.findLast((line) => /^graph \S+.*: \d+\/\d+/.test(line));
  const memoryMessage = lines.find((line) =>
    /FATAL ERROR: .*heap out of memory|FATAL ERROR: .*Allocation failed.*memory|terminate called after throwing an instance of 'std::bad_alloc'/i.test(line));
  const outcome = result.code === 124 || /timeout: sending signal (?:TERM|KILL)/.test(stderr)
    ? "wall-limit"
    : memoryMessage ? "killed-for-memory" : "crashed";
  return { outcome, ...result,
    ...(memoryMessage && outcome === "killed-for-memory" ? { memoryMessage: memoryMessage.slice(0, 260) } : {}),
    ...(lastProgress ? { lastProgress: lastProgress.slice(0, 260) } : {}),
    ...(errorMessage ? { message: errorMessage.slice(0, 300) } : {}), stderrTail };
}

export async function writeAtomic(path, data) {
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, data);
  await rename(temporary, path);
}
