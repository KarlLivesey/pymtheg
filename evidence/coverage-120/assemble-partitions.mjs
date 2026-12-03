// SPDX-License-Identifier: MIT
// Usage: node evidence/coverage-120/assemble-partitions.mjs SCRATCH OUTPUT BUILD_SHA256
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { missColumns, verifyModes } from "../../scripts/sweep/coverage-refresh-data.mjs";

const [scratch, output, digest] = process.argv.slice(2);
if (!scratch || !output || !/^[a-f0-9]{64}$/.test(digest ?? "")) {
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
      if (!expected.has(repo.id) || expected.get(repo.id) !== repo.commit || repo.language !== language) {
        throw Error(`Unexpected or duplicate attempt for ${repo.id} in ${part}`);
      }
      expected.delete(repo.id);
      repos.set(repo.id, repo);
    }
    if (expected.size) throw Error(`Missing attempts in ${part}: ${[...expected.keys()].join(", ")}`);
  }
  modes[name] = { mode, release, missColumns, repos: pins.flatMap(({ id }) => repos.has(id) ? [repos.get(id)] : []) };
}

verifyModes(modes, pins);
mkdirSync(output, { recursive: true });
for (const [name, data] of Object.entries(modes)) {
  writeFileSync(join(output, `${name}-export.json`), `${JSON.stringify(data)}\n`);
}
