// SPDX-License-Identifier: MIT
// Running the sweep over one repository.

import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { installation, installerCommand, missingPackages } from "./install.mjs";
import { changedPaths, checkoutState, nestedDependencyDirectories } from "./run-checkout.mjs";
import { clean, environment, exists, gitEnvironment, languageExtensions, measured, processFailure, tail } from "./run-env.mjs";
import { installRootProblem } from "./run-install-root.mjs";
import { lineForOffset, selectSearchSample, summarizeIndex } from "./run-summary.mjs";

async function corpusSize(root, listing) {
  const files = Object.fromEntries(Object.keys(languageExtensions).map((key) => [key, 0]));
  const lines = { ...files };
  const samples = {};
  for (const item of listing.split("\0")) {
    const tab = item.indexOf("\t");
    if (tab < 0 || !/^100(?:644|755) blob /.test(item.slice(0, tab))) continue;
    const path = item.slice(tab + 1);
    const language = Object.keys(languageExtensions).find((key) => languageExtensions[key].test(path));
    if (!language) continue;
    const source = await readFile(join(root, path));
    files[language]++;
    lines[language] += source.reduce((total, byte) => total + (byte === 10), 0)
      + (source.length > 0 && source.at(-1) !== 10 ? 1 : 0);
    samples[language] ??= path;
  }
  return { files, lines, samples };
}

// toolchain: "go" or "rust" for an opt-in offline toolchain run (C-43 adds Rust).
// installRoot: C-74's configured independent root for this pin, from the
// verified selection (effectiveInstallRoot); installed mode only.
// rustInputs: C-109's declaration file for this pin (Rust mode only), bound
// through the CLI's own machine-local setting after init answers --trust.
export async function runRepository(repo, release, scratch, limitSeconds, installed, toolchain, installRoot, rustInputs) {
  // A retry gets a distinct directory even if a previous child is winding down.
  const work = join(scratch, "work", ...repo.id.split("/"), repo.commit, randomUUID());
  const root = join(work, "checkout");
  const record = { id: repo.id, language: repo.language, commit: repo.commit,
    attempt: relative(scratch, work), limitSeconds,
    ...(installed && installRoot ? { installRoot } : {}), queries: [] };
  const started = performance.now();
  let peak = null;
  let stage = "prepare";
  const redact = (message) => clean(message, root, scratch);
  const elapsed = () => Math.round(performance.now() - started) / 1000;
  const finalize = (outcome, failure) => ({ ...record, outcome, ...(failure ? { failure } : {}),
    wallSeconds: elapsed(), peakRssKiB: peak });
  const run = async (label, command, args, env, foreground, cwd = root) => {
    stage = label;
    const log = join(work, label);
    const seconds = limitSeconds - elapsed();
    if (seconds <= 0) throw { outcome: "wall-limit", stage };
    const process = await measured({ command, args, cwd, log, seconds, env, foreground });
    if (process.peakRssKiB !== null) peak = Math.max(peak ?? 0, process.peakRssKiB);
    return { process, log };
  };
  const fail = async ({ process, log }, message) => {
    throw { ...processFailure(process, redact(await tail(`${log}.err`)), message && redact(message)), stage };
  };
  const git = async (label, ...args) => {
    const runResult = await run(label, "git", ["-c", "core.hooksPath=/dev/null", ...args], gitEnvironment);
    if (runResult.process.code !== 0) await fail(runResult);
    return readFile(`${runResult.log}.out`, "utf8");
  };
  const cli = async (label, args, expectedCommand) => {
    // Source-only CLI calls have no toolchain children. Keep timeout alive
    // after a forced kill so GNU time can collect the CLI's peak RSS.
    const runner = installed ? "unshare" : process.execPath;
    const argv = installed
      ? ["--user", "--map-root-user", "--net", "--", process.execPath, release.entry, ...args]
      : [release.entry, ...args];
    const runResult = await run(label, runner, argv, environment, !toolchain);
    let body;
    // Exit 2 with a normal graph response means incomplete, so keep its facts.
    if ([0, 2, 3].includes(runResult.process.code)) {
      try {
        body = JSON.parse(await readFile(`${runResult.log}.out`, "utf8"));
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
    }
    if (expectedCommand) {
      if (body?.schema !== "pymtheg.graph/v1" || body.command !== expectedCommand ||
          ![0, 2].includes(runResult.process.code) || body.exitCode !== runResult.process.code || !body.counts) {
        const message = body?.error?.message ?? ([0, 2, 3].includes(runResult.process.code)
          ? "Expected a released graph JSON response" : undefined);
        await fail(runResult, message);
      }
    } else if (runResult.process.code === 2 && label === "init" && body?.created === true &&
        body.root === root && body.documentation?.status === "unavailable") {
      // Init already created the workspace and reports the documentation preview
      // separately. The graph sweep can proceed with that workspace.
      record.documentationPreview = "unavailable";
    } else if (runResult.process.code !== 0) {
      await fail(runResult, body?.documentation?.message ?? body?.error?.message);
    }
    return { ...runResult.process, body };
  };
  const graph = (label, command, ...args) => cli(label, ["graph", command, ...args, "--root", ".", "--json"], command);
  const query = async (command, ...args) => {
    const response = await graph(`query-${command}`, command, ...args, "--no-sync", "--limit", "25");
    const { body } = response;
    record.queries.push({ command, status: body.status, exitCode: response.code,
      resultCounts: body.resultCounts, truncated: body.truncated });
    return body.data;
  };
  const locate = async (entry) => {
    if (!entry.range) return null;
    const path = resolve(root, entry.path);
    if (!path.startsWith(`${root}/`)) return null;
    return lineForOffset(await readFile(path, "utf8"), entry.range.start);
  };
  try {
    await mkdir(root, { recursive: true });
    await git("git-init", "init", "--template=", "--quiet");
    await git("fetch", "fetch", "--depth", "1", "--no-tags", "--no-recurse-submodules", repo.url, repo.commit);
    await git("checkout", "checkout", "--quiet", "--detach", "FETCH_HEAD");
    if ((await git("verify", "rev-parse", "--verify", "HEAD")).trim() !== repo.commit) {
      throw Error("Checkout does not match the pinned commit");
    }
    const tracked = await git("tree", "ls-tree", "-rz", "--full-tree", "HEAD");
    stage = "size";
    const { files, lines, samples } = await corpusSize(root, tracked);
    record.trackedSource = { files, lines };
    if (installed) {
      stage = "install";
      // One package root: the checkout root, or a configured independent root.
      // Its outcome, and a failure with the record outcome it implies.
      const prepare = async (directory, label, options) => {
        const setup = await installation(directory, scratch, options);
        if (setup.status) return { entry: setup, outcome: "install-unavailable" };
        const { manager, version: expected, prefix = [], args, env } = setup;
        const entry = { manager, args: args.map(redact), status: "failed" };
        let command;
        try {
          command = await installerCommand(setup, scratch);
        } catch (error) {
          entry.reason = "installer-download-failed";
          return { entry, outcome: "install-unavailable", failure: { stage, message: redact(error.message) } };
        }
        const probe = await run(`${label}-version`, command, [...prefix, "--version"], env, false, directory);
        const version = (await readFile(`${probe.log}.out`, "utf8")).trim().replace(/^v(?=\d)/, "");
        if (probe.process.code !== 0 || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version) || expected && version !== expected) {
          entry.reason = "installer-version-unavailable";
          return { entry, outcome: "install-unavailable", failure: { stage, code: probe.process.code } };
        }
        entry.version = version;
        const install = await run(label, command, [...prefix, ...args], env, false, directory);
        entry.status = install.process.code === 0 ? "installed" : "failed";
        entry.exitCode = install.process.code;
        if (install.process.code !== 0) {
          const stderr = redact(await tail(`${install.log}.err`));
          const diagnostic = /\b(?:ERESOLVE|EUSAGE|ENOSPC|EAI_AGAIN|ECONNRESET|ETIMEDOUT|ERR_PNPM_[A-Z_]+)\b/.exec(stderr)?.[0];
          if (diagnostic) entry.reason = diagnostic;
          const { outcome, ...details } = processFailure(install.process, stderr);
          return { entry, outcome: outcome === "wall-limit" ? outcome : "install-unavailable", failure: { ...details, stage } };
        }
        // Exit 0 is not enough (an `omit=dev` configuration installs without
        // the typings): every declared package must be on disk.
        const missing = await missingPackages(directory);
        if (missing.length) {
          entry.status = "incomplete";
          entry.reason = "incomplete-install";
          entry.missing = missing.slice(0, 20);
          entry.missingCount = missing.length;
          return { entry, outcome: "install-unavailable", failure: { stage } };
        }
        return { entry };
      };
      // C-74: the configured root is checked on the fresh checkout, before
      // any installer runs.
      const rootProblem = record.installRoot && await installRootProblem(root, tracked, record.installRoot);
      // This Nest pin documents the peer resolution mode in CONTRIBUTING.md.
      const prepared = await prepare(root, "install", {
        legacyPeerDeps: repo.id === "nestjs/nest" &&
          repo.commit === "085f83a168e9edbedfe9560428dcfd270073ae00",
      });
      record.install = prepared.entry;
      if (prepared.outcome) return finalize(prepared.outcome, prepared.failure);
      if (record.installRoot) {
        // C-74: after the root install, the configured root. The record says
        // whether the measured graph has it installed; an attempt whose graph
        // inputs cannot be accounted for is declined.
        stage = "install-roots";
        const path = record.installRoot;
        const decline = (reason, details) => {
          Object.assign(record.install, { preparation: "declined", reason, ...details });
          return finalize("install-unavailable", { stage });
        };
        // Dependency directories anywhere in the configured root that this
        // run did not install (tracked, or made by the root install) would
        // be analysed as if prepared.
        // A link out of the checkout could load anything.
        const reachable = await nestedDependencyDirectories(root, path);
        if (reachable.external.length) return decline("unaccounted-external-link", { unaccounted: reachable.external.slice(0, 5) });
        if (reachable.found.length) return decline("unaccounted-dependencies", { unaccounted: reachable.found.slice(0, 5) });
        // The root install must have left the configured root as checked out.
        const status = await git("install-roots-status", "status", "--porcelain=v1", "-z", "--untracked-files=all",
          "--ignored=matching", "--", path);
        if (status) return decline("changed-before-install", {
          unaccounted: status.split("\0").filter(Boolean).slice(0, 5).map((line) => redact(line.slice(3))) });
        if (rootProblem) {
          record.install.root = { path, status: "unsupported", reason: rootProblem };
          record.install.preparation = "root-only";
        } else {
          const before = await checkoutState(root);
          const nested = await prepare(join(root, path), "install-root", {});
          record.install.root = { path, ...nested.entry,
            ...(nested.failure?.stderrTail && { stderrTail: nested.failure.stderrTail }) };
          if (nested.outcome === "wall-limit") return finalize("wall-limit", { ...nested.failure, root: path });
          if (nested.outcome) await rm(join(root, path, "node_modules"), { recursive: true, force: true });
          record.install.preparation = nested.outcome ? "root-only" : "configured-root";
          // Only the prepared root's node_modules may differ, byte for byte.
          // The prepared root's node_modules is exempt only when it is that
          // root's own real directory, not a link to dependencies elsewhere.
          const modules = join(root, path, "node_modules");
          const own = !nested.outcome && (await lstat(modules).catch(() => undefined))?.isDirectory() &&
            await realpath(modules) === join(await realpath(root), path, "node_modules");
          const after = await checkoutState(root, new Set(own ? [`${path}/node_modules`] : []));
          const changed = changedPaths(before, after);
          if (changed.length) return decline("unaccounted-preparation-change", {
            unaccounted: changed.slice(0, 5).map(redact), unaccountedCount: changed.length });
        }
      }
    }
    stage = "init";
    // Never use project-supplied Pymtheg settings. init creates default settings.
    if (await exists(join(root, ".pymtheg"))) throw Error("Checkout contains existing Pymtheg settings or storage");
    // Since C-44 only this machine's trust answer turns a toolchain route on:
    // a toolchain mode answers --trust (in the run's isolated configuration
    // folder, scripts/isolated-home.mjs), and the committed settings turn the
    // other route off, which committed settings may still do.
    await cli("init", ["init", ".", "--name", repo.id, ...(toolchain ? ["--trust"] : []), "--format", "json"]);
    if (rustInputs) {
      if (toolchain !== "rust") throw Error("Declared Rust inputs need the Rust toolchain mode");
      // C-109: the same machine-local setting a user records, in the run's
      // isolated configuration; nothing in the checkout declares inputs.
      record.rustInputs = { declaration: createHash("sha256").update(await readFile(rustInputs)).digest("hex") };
      await cli("rust-inputs", ["trust", "--rust-inputs", rustInputs, "."]);
    }
    if (toolchain) {
      const path = join(root, ".pymtheg/settings.json");
      const settings = JSON.parse(await readFile(path, "utf8"));
      const other = toolchain === "go" ? "rust" : "go";
      settings.graph = { ...settings.graph, toolchain: { [other]: false } };
      await writeFile(path, `${JSON.stringify(settings, null, 2)}\n`);
    }
    const cold = await graph("cold", "index");
    record.cold = { wallSeconds: cold.wallSeconds, cpuSeconds: cold.cpuSeconds, peakRssKiB: cold.peakRssKiB, exitCode: cold.code, status: cold.body.status };
    record.index = await summarizeIndex(cold.body, locate, redact);
    if (toolchain === "go") {
      const state = cold.body.toolchain?.go;
      if (!state) throw Error("Go toolchain run did not report its state");
      const { version, configuration, packages, universeClean, errors, upgradedLinks, confirmedLinks, verifiedSets, disagreements } = state;
      record.toolchain = { state: state.state, ...(state.reason && { reason: redact(state.reason) }),
        version, configuration, packages, universeClean, errorCount: errors?.length,
        upgradedLinks, confirmedLinks, verifiedSets, disagreements };
    } else if (toolchain === "rust") {
      record.toolchain = rustToolchainRecord(cold.body.toolchain?.rust, redact);
    } else if (cold.body.toolchain) throw Error("Unexpected toolchain state in a default source-only run");
    const warm = await graph("warm", "index");
    record.warm = { wallSeconds: warm.wallSeconds, cpuSeconds: warm.cpuSeconds, peakRssKiB: warm.peakRssKiB, exitCode: warm.code,
      status: warm.body.status, unchanged: warm.body.sync.report.unchanged };
    if (toolchain) record.warmToolchainState = warm.body.toolchain?.[toolchain]?.state ?? "absent";
    if (toolchain === "rust") {
      // C-109: cold and warm cache provenance.
      const [coldRust, warmRust] = [cold, warm].map((step) => step.body.toolchain?.rust);
      record.warmToolchainCached = warmRust?.cached === true;
      record.warmToolchainSameKey = typeof coldRust?.key === "string" && coldRust.key === warmRust?.key;
    }
    await query("status");
    const found = await query("search", "init");
    const sample = selectSearchSample(found?.matches, repo.language);
    if (sample) {
      record.querySample = { file: sample.file, line: sample.line, name: sample.name };
      await query("callees", sample.id);
    }
    const path = sample?.file ?? samples[repo.language];
    if (path) await query("file", path);
    return finalize("finished");
  } catch (error) {
    if (error.outcome) {
      const { outcome, ...failure } = error;
      return finalize(outcome, failure);
    }
    return finalize("crashed", { stage, message: redact(error.message).slice(0, 300) });
  }
}

/**
 * C-43: the Rust route's public record. Reasons go through redact (no
 * machine paths); a partial index lists how many causes it found.
 */
export function rustToolchainRecord(state, redact) {
  if (!state) throw Error("Rust toolchain run did not report its state");
  const { version, configuration, partial, upgradedLinks, upgradedSeen, upgradedNoneSeen, confirmedLinks, disagreements, withheld, libraryAnswers, degraded, allFeatures } = state;
  // D17 clarified: the upgrades by selection label, so the public record
  // gives Level 2 counting only none-seen links beside the route’s figure.
  return { state: state.state, ...(state.reason && { reason: redact(state.reason) }),
    version, configuration, ...(partial && { partialCount: partial.length }),
    upgradedLinks, upgradedSeen, upgradedNoneSeen, confirmedLinks, disagreements, withheld, libraryAnswers,
    ...(degraded && { degraded }), ...(allFeatures && { allFeatures: { ...allFeatures, ...(allFeatures.reason && { reason: redact(allFeatures.reason) }) } }),
    // C-109: commits, trees and digests only; the report has no machine paths.
    ...(state.inputs && { cached: state.cached === true, inputs: state.inputs }) };
}
