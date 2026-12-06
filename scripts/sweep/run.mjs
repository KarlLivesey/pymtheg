// SPDX-License-Identifier: MIT
import "../isolated-home.mjs";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { installRelease, localBuild } from "./run-build.mjs";
import { compare, environment, exists, writeAtomic } from "./run-env.mjs";
import { checkedInstallRoots, effectiveInstallRoot, receiptMatchesInstallRoot } from "./run-install-root.mjs";
import { runRepository } from "./run-repository.mjs";

export { buildDigest, graphBuildDigestScheme, graphBuildInputs, localBuild, requiredGraphBuildFiles } from "./run-build.mjs";
export { changedPaths, checkoutState, nestedDependencyDirectories } from "./run-checkout.mjs";
export { gitEnvironment, measured, processFailure } from "./run-env.mjs";
export { checkedInstallRoots, effectiveInstallRoot, installRootFor, installRootProblem, receiptMatchesInstallRoot } from "./run-install-root.mjs";
export { runRepository, rustToolchainRecord } from "./run-repository.mjs";
export { lineForOffset, linkShares, reasonFamily, selectSearchSample, summarizeIndex } from "./run-summary.mjs";

// Installed records are keyed by the code that installs and measures them.
const recordSources = ["install.mjs", "install-missing.mjs", "install-yarn.mjs", "run.mjs", "run-build.mjs", "run-checkout.mjs",
  "run-env.mjs", "run-install-root.mjs", "run-repository.mjs", "run-summary.mjs"];

async function sourceDigest(names) {
  const hash = createHash("sha256");
  for (const name of names) hash.update(await readFile(new URL(`./${name}`, import.meta.url)));
  return hash.digest("hex");
}

async function checkedSelection(path) {
  const repos = JSON.parse(await readFile(path, "utf8"));
  const owners = new Set();
  const ids = new Set();
  for (const repo of repos) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo.id) || repo.id.split("/").some((part) => /^\.+$/.test(part)) ||
        repo.url !== `https://github.com/${repo.id}.git` || !/^[0-9a-f]{40}$/.test(repo.commit) ||
        !["typescript", "go", "rust"].includes(repo.language)) {
      throw Error("Expected a public GitHub URL, repository ID, full commit SHA and supported language");
    }
    const id = repo.id.toLowerCase();
    const owner = `${repo.language}:${id.split("/")[0]}`;
    if (ids.has(id)) throw Error(`Duplicate repository: ${repo.id}`);
    if (owners.has(owner)) throw Error(`Duplicate owner in language: ${owner}`);
    ids.add(id);
    owners.add(owner);
  }
  return repos;
}

/** Each opt-in mode runs on the pins of one language. */
export const modeLanguage = { installed: "typescript", "go-toolchain": "go", "rust-toolchain": "rust" };

/**
 * C-109: each `REPO@COMMIT=DECLARATION` binding names one selected Rust pin
 * exactly and an absolute declaration file; anything else is refused before
 * any run. The digest covers every binding's pin and declaration bytes, so
 * records from other inputs are never reused.
 */
export async function rustInputBindings(values, repos, toolchain) {
  const bindings = new Map();
  if (!values.length) return Object.assign(bindings, { digest: "" });
  if (toolchain !== "rust") throw Error("--rust-inputs needs --rust-toolchain");
  const hash = createHash("sha256");
  for (const value of [...values].sort()) {
    const match = /^([^@=\s]+)@([0-9a-f]{40})=(\/.+)$/.exec(value);
    if (!match) throw Error(`--rust-inputs ${value}: use REPO@COMMIT=/absolute/declaration.json`);
    const [, id, commit, file] = match;
    if (!repos.some((repo) => repo.id === id && repo.commit === commit))
      throw Error(`--rust-inputs ${id}@${commit} is not a selected Rust pin`);
    if (bindings.has(`${id}@${commit}`)) throw Error(`--rust-inputs ${id}@${commit} is bound twice`);
    bindings.set(`${id}@${commit}`, file);
    hash.update(`${id}@${commit}\0`).update(await readFile(file)).update("\0");
  }
  return Object.assign(bindings, { digest: hash.digest("hex").slice(0, 16) });
}

async function main() {
  const { values } = parseArgs({ options: {
    manifest: { type: "string", default: "sweep/repos.json" },
    scratch: { type: "string", default: process.env.PYM_SCRATCH },
    parallel: { type: "string", default: "1" },
    "wall-minutes": { type: "string", default: "60" },
    "local-build": { type: "string" },
    installed: { type: "boolean" },
    "go-toolchain": { type: "boolean" },
    "rust-toolchain": { type: "boolean" },
    // C-109: REPO@COMMIT=DECLARATION, one per pin (Rust mode only).
    "rust-inputs": { type: "string", multiple: true },
    "serial-pin": { type: "string", multiple: true },
    "retry-unfinished": { type: "boolean" },
    output: { type: "string" },
    "install-roots": { type: "string", default: fileURLToPath(new URL("../../sweep/install-roots.json", import.meta.url)) },
  } });
  const parallel = Number(values.parallel);
  // `none`: every pin runs to completion, so the result does not depend on machine speed.
  const limitSeconds = values["wall-minutes"] === "none" ? Infinity : 60 * Number(values["wall-minutes"]);
  if (!values.scratch || !Number.isInteger(parallel) || parallel < 1 || parallel > 12 ||
      Number.isNaN(limitSeconds) || limitSeconds <= 0) {
    throw Error("Use --scratch (or PYM_SCRATCH), --parallel 1..12 and a positive --wall-minutes or none");
  }
  const scratch = resolve(values.scratch);
  const opted = ["installed", "go-toolchain", "rust-toolchain"].filter((name) => values[name]);
  if (opted.length > 1) throw Error("Choose one opt-in mode per run");
  const mode = opted[0] ?? "source-only (default)";
  const toolchain = values["go-toolchain"] ? "go" : values["rust-toolchain"] ? "rust" : undefined;
  const repos = (await checkedSelection(values.manifest)).filter((repo) =>
    !opted.length || repo.language === modeLanguage[mode]);
  const rustInputs = await rustInputBindings(values["rust-inputs"] ?? [], repos, toolchain);
  const selectedRoots = values.installed
    ? checkedInstallRoots(JSON.parse(await readFile(values["install-roots"], "utf8"))) : undefined;
  const rootOf = (repo) => effectiveInstallRoot(selectedRoots, repo, values.installed);
  const release = values["local-build"] ? await localBuild(scratch, values["local-build"]) : await installRelease(scratch);
  const recordsDirectory = values.installed
    ? join(scratch, "installed-records", await sourceDigest(recordSources), release.sha256 ?? "release")
    : toolchain ? join(scratch, `${toolchain}-toolchain-records`, release.sha256 ?? "release",
      ...(rustInputs.size ? [`inputs-${rustInputs.digest}`] : []))
    : join(scratch, release.sha256 ? "build-records" : "records", release.sha256 ?? "");
  const outputPath = values.output ? resolve(values.output) : join(scratch, `results${mode === "source-only (default)" ? "" : `-${mode}`}${release.sha256 ? `-${release.sha256}` : ""}.json`);
  await mkdir(recordsDirectory, { recursive: true });
  const records = new Map();
  const recordPath = (repo) => join(recordsDirectory, ...repo.id.split("/"), `${repo.commit}.json`);
  for (const repo of repos) {
    const path = recordPath(repo);
    if (await exists(path)) {
      const record = JSON.parse(await readFile(path, "utf8"));
      if (receiptMatchesInstallRoot(record, rootOf(repo)) &&
          (!values["retry-unfinished"] || record.outcome === "finished" || record.outcome === "install-unavailable"))
        records.set(repo.id, record);
    }
  }
  const pending = repos.filter((repo) => !records.has(repo.id));
  const saveResults = () => writeAtomic(outputPath, [
    "{", `  "release": ${JSON.stringify(release.provenance)},`, `  "mode": ${JSON.stringify(mode)},`, '  "repos": [',
    [...records].sort(([a], [b]) => compare(a, b)).map(([, record]) => `    ${JSON.stringify(record)}`).join(",\n"),
    "  ]", "}", "",
  ].join("\n"));
  await saveResults();
  // The Rust route's crate cache: one private copy per sweep, so another
  // process fetching into the shared cache cannot change it mid-run (a pin
  // without a Cargo.lock checks every archive in it).
  if (toolchain === "rust" && pending.length) {
    const shared = environment.CARGO_HOME ?? join(homedir(), ".cargo");
    const own = join(scratch, "cargo-home");
    await rm(own, { recursive: true, force: true });
    await mkdir(own, { recursive: true });
    for (const part of ["registry", "git", "config.toml", "config"])
      if (await exists(join(shared, part)))
        await promisify(execFile)("cp", ["-a", "--reflink=auto", join(shared, part), own]);
    environment.CARGO_HOME = own;
  }
  console.error(`${pending.length} pending; ${records.size} recorded; ${parallel} workers`);
  // Serialize writes to the aggregate while each worker uses independent checkouts.
  let output = Promise.resolve();
  const run = async (repo) => {
    console.error(`${repo.id} started`);
    const record = await runRepository(repo, release, scratch, limitSeconds, values.installed, toolchain, rootOf(repo),
      rustInputs.get(`${repo.id}@${repo.commit}`));
    await mkdir(join(recordsDirectory, ...repo.id.split("/")), { recursive: true });
    await writeAtomic(recordPath(repo), `${JSON.stringify(record)}\n`);
    records.set(repo.id, record);
    output = output.then(saveResults);
    await output;
    console.error(`${repo.id} ${record.outcome} (${record.wallSeconds} s)`);
  };
  const serial = new Set(values["serial-pin"]);
  const ordinary = pending.filter(({ id }) => !serial.has(id));
  await Promise.all(Array.from({ length: parallel }, async () => {
    for (let repo; (repo = ordinary.shift()); ) await run(repo);
  }));
  for (const repo of pending.filter(({ id }) => serial.has(id))) await run(repo);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
