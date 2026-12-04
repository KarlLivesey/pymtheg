// SPDX-License-Identifier: MIT
// Usage: node evidence/coverage-120/assemble-partitions.mjs SCRATCH OUTPUT BUILD_SHA256 [--retry EXPORT ...]
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { missColumns, usedToolchain, verifyModes } from "../../scripts/sweep/coverage-refresh-data.mjs";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { retry: { type: "string", multiple: true } },
});
const [scratch, output, digest] = positionals;
if (positionals.length !== 3 || !scratch || !output || !/^[a-f0-9]{64}$/.test(digest ?? "")) {
  throw Error("Expected the sweep scratch directory, output directory and frozen build SHA-256");
}

const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const pins = read(new URL("../../sweep/repos-120.json", import.meta.url));
const compiler = "microsoft/TypeScript";
const mountpoint = "awslabs/mountpoint-s3";
const partitions = {
  bare: [
    ["go-40/source-only", "go"],
    ["rust-40/source-only", "rust"],
    ["typescript-39/source-only", "typescript", (id) => id !== compiler],
    ["compiler/source-only", "typescript", (id) => id === compiler],
  ],
  installed: [
    ["typescript-39/installed", "typescript", (id) => id !== compiler],
    ["compiler/installed", "typescript", (id) => id === compiler],
  ],
  "go-toolchain": [["go-40/trusted", "go"]],
  "rust-toolchain": [
    ["rust-39/trusted", "rust", (id) => id !== mountpoint],
    ["mountpoint/trusted", "rust", (id) => id === mountpoint],
  ],
};

let release;
const modes = {};
for (const [name, parts] of Object.entries(partitions)) {
  const mode = name === "bare" ? "source-only (default)" : name;
  const repos = new Map();
  for (const [part, language, include = () => true] of parts) {
    const exportPath = join(scratch, part, "export.json");
    const input = read(exportPath);
    if (input.mode !== mode || !isDeepStrictEqual(input.missColumns, missColumns)) {
      throw Error(`Invalid mode or inventory columns in ${part}`);
    }
    if (input.release?.sha256 !== digest || !input.release.node ||
        (release && !isDeepStrictEqual(input.release, release))) {
      throw Error(`Unexpected build in ${part}`);
    }
    release ??= input.release;

    const expected = new Map(pins.filter((pin) => pin.language === language && include(pin.id))
      .map((pin) => [pin.id, pin.commit]));
    for (const repo of input.repos) {
      if (!expected.has(repo.id) || expected.get(repo.id) !== repo.commit || repo.language !== language ||
          repo.build !== undefined || repo.measuredCommit !== undefined) {
        throw Error(`Unexpected or duplicate attempt for ${repo.id} in ${part}`);
      }
      expected.delete(repo.id);
      repos.set(repo.id, repo);
    }
    if (expected.size) throw Error(`Missing attempts in ${part}: ${[...expected.keys()].join(", ")}`);
  }
  modes[name] = { mode, release, missColumns, repos: pins.flatMap(({ id }) => repos.has(id) ? [repos.get(id)] : []) };
}

function usable(repo, mode) {
  if (!repo.counts) return false;
  if (mode === "bare") return true;
  if (mode === "installed") return repo.install?.status === "installed";
  return usedToolchain(repo);
}

function selectRetries(files) {
  const selected = { ...modes };
  for (const file of files) {
    const retry = read(file);
    const name = retry.mode === "source-only (default)" ? "bare" : retry.mode;
    if (!Object.hasOwn(modes, name) || !isDeepStrictEqual(retry.release, release) ||
        !isDeepStrictEqual(retry.missColumns, missColumns)) {
      throw Error(`Invalid retry export ${file}`);
    }
    const original = modes[name];
    const expected = new Map(original.repos.map((repo) => [repo.id, repo]));
    const byId = new Map();
    for (const repo of retry.repos) {
      const prior = expected.get(repo.id);
      if (!prior || prior.commit !== repo.commit || prior.language !== repo.language || byId.has(repo.id) ||
          repo.build !== undefined || repo.measuredCommit !== undefined) {
        throw Error(`Unexpected or duplicate ${name} retry for ${repo.id}`);
      }
      byId.set(repo.id, repo);
    }
    // Check scores even for retry attempts that will not be selected.
    verifyModes({ ...modes, [name]: { ...original, repos: original.repos.map((repo) => byId.get(repo.id) ?? repo) } }, pins);
    const current = selected[name];
    selected[name] = { ...current, repos: current.repos.map((repo) => {
      const next = byId.get(repo.id);
      return next && !usable(repo, name) && usable(next, name) ? next : repo;
    }) };
  }
  return selected;
}

function writeExports(directory, data) {
  mkdirSync(directory, { recursive: true });
  for (const [name, mode] of Object.entries(data)) {
    writeFileSync(join(directory, `${name}-export.json`), `${JSON.stringify(mode)}\n`);
  }
}

verifyModes(modes, pins);
const selected = values.retry?.length ? selectRetries(values.retry) : undefined;
if (selected) {
  const prepared = join(output, "prepared");
  mkdirSync(prepared, { recursive: true });
  if (realpathSync(prepared) === realpathSync(output)) throw Error("Prepared output must have its own directory");
  writeExports(prepared, selected);
}
writeExports(output, modes);
