// SPDX-License-Identifier: MIT
/**
 * C-43: proc macros in a run: the metadata-only proof for workspace macros
 * no consumer needs built, and the files where a macro failed to expand.
 */
import { readFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { z } from "zod";
import { runProcess } from "../../../backends/process.js";
import { toolMessage } from "../../tool-message.js";
import type { Metadata, MetadataTarget } from "./toolchain-cargo.js";
import type { InactiveRanges } from "./toolchain-inactive.js";
import { cancelled } from "./toolchain-install.js";
import { confinedFile } from "./toolchain-prepare.js";

interface CargoUnit {
  pkg_id: string;
  target: MetadataTarget;
  mode: string;
  platform: string | null;
  features: string[];
  dependencies: { index: number }[];
}

/** One line of `cargo check --message-format=json`. */
const cargoMessage = z.object({ reason: z.unknown(), success: z.unknown() });
/** The fields of a `compiler-artifact` message this check reads. */
const cargoArtifact = z.object({
  package_id: z.string(),
  target: z.object({
    kind: z.array(z.string()),
    name: z.string(),
    src_path: z.string(),
  }),
  profile: z.object({ test: z.unknown() }),
  features: z.array(z.string()),
  filenames: z.array(z.string()),
});

function sameMacroTarget(actual: MetadataTarget, expected: MetadataTarget) {
  return (
    actual.name === expected.name &&
    actual.src_path === expected.src_path &&
    actual.kind.length === 1 &&
    actual.kind[0] === "proc-macro"
  );
}

/**
 * In a complete all-targets check, a workspace proc macro with no incoming
 * unit edge is checked as a root. No selected consumer needs its dylib.
 * Cargo represents the library's test harness as a second check root.
 */
export async function metadataOnlyMacros(
  metadata: Metadata,
  names: string[],
  project: string,
  capturedSources: ReadonlyMap<string, string>,
  targetDir: string,
  cargo: string,
  options: Parameters<typeof runProcess>[2],
): Promise<boolean> {
  try {
    if (metadata.workspace_root !== project || !metadata.resolve) return false;
    const candidates = new Map<string, MetadataTarget>();
    const packages = new Set(metadata.packages.map((pkg) => pkg.id));
    if (packages.size !== metadata.packages.length) return false;
    const members = new Set(metadata.workspace_members);
    const nodes = new Set(metadata.resolve.nodes.map((node) => node.id));
    const consumedPackages = new Set(
      metadata.resolve.nodes.flatMap((node) => node.deps.map((dep) => dep.pkg)),
    );
    for (const name of names) {
      const matches = metadata.packages.flatMap((pkg) =>
        pkg.targets
          .filter((target) => target.name.replace(/-/g, "_") === name)
          .map((target) => ({ pkg, target })),
      );
      const match = matches[0];
      if (!match || matches.length !== 1) return false;
      const { pkg, target } = match;
      if (
        !members.has(pkg.id) ||
        !nodes.has(pkg.id) ||
        consumedPackages.has(pkg.id) ||
        target.kind.length !== 1 ||
        target.kind[0] !== "proc-macro" ||
        typeof target.test !== "boolean" ||
        !confinedFile(target.src_path) ||
        capturedSources.get(target.src_path) !==
          readFileSync(target.src_path, "utf8")
      )
        return false;
      candidates.set(pkg.id, target);
    }
    if (candidates.size !== names.length) return false;

    const command = [
      "check",
      "--offline",
      "--locked",
      "--workspace",
      "--all-targets",
    ];
    const env = {
      ...options.env,
      CARGO_TARGET_DIR: targetDir,
      CARGO_BUILD_BUILD_DIR: targetDir,
    };
    // Match the implicit host build. An explicit --target <host> changes
    // Cargo's host/dependency flags and output layout.
    const result = await runProcess(
      cargo,
      ["-Zunstable-options", ...command, "--unit-graph"],
      { ...options, env: { ...env, RUSTC_BOOTSTRAP: "1" } },
    );
    cancelled(result);
    if (result.kind !== "exited" || result.code !== 0) return false;
    const graph = JSON.parse(result.stdout) as {
      version: number;
      units: CargoUnit[];
      roots: number[];
    };
    if (
      graph.version !== 1 ||
      !Array.isArray(graph.units) ||
      !Array.isArray(graph.roots)
    )
      return false;
    const validIndex = (index: number) =>
      Number.isInteger(index) && index >= 0 && index < graph.units.length;
    const roots = new Set(graph.roots);
    if (roots.size !== graph.roots.length || !graph.roots.every(validIndex))
      return false;
    const incoming = new Set<number>();
    for (const unit of graph.units) {
      if (!packages.has(unit.pkg_id) || !Array.isArray(unit.dependencies))
        return false;
      for (const dep of unit.dependencies) {
        if (!validIndex(dep.index)) return false;
        incoming.add(dep.index);
      }
    }
    const featureKey = (features: string[]) => {
      if (
        !Array.isArray(features) ||
        features.some((value) => typeof value !== "string")
      )
        throw Error("invalid Cargo features");
      return JSON.stringify([...features].sort());
    };
    const features = new Map<string, string>();
    for (const [packageId, target] of candidates) {
      const units = graph.units
        .map((unit, index) => ({ unit, index }))
        .filter(
          ({ unit }) =>
            unit.pkg_id === packageId &&
            unit.target.kind.includes("proc-macro"),
        );
      const expectedCount = target.test ? 2 : 1;
      if (units.length !== expectedCount) return false;
      const key = featureKey(units[0]!.unit.features);
      if (
        !units.every(
          ({ unit, index }) =>
            sameMacroTarget(unit.target, target) &&
            unit.mode === "check" &&
            unit.platform === null &&
            roots.has(index) &&
            !incoming.has(index) &&
            featureKey(unit.features) === key,
        )
      )
        return false;
      features.set(packageId, key);
    }

    // Use isolated outputs after analyzer diagnostics. A successful check
    // confirms completion for both the library and its selected test unit.
    const check = await runProcess(
      cargo,
      [...command, "--message-format=json"],
      {
        ...options,
        env,
      },
    );
    cancelled(check);
    if (check.kind !== "exited" || check.code !== 0) return false;
    const completed = new Map<string, Set<boolean>>();
    const files = new Set<string>();
    let finished = false;
    for (const line of check.stdout.trim().split("\n")) {
      if (finished) return false;
      const raw: unknown = JSON.parse(line);
      const message = cargoMessage.parse(raw);
      if (message.reason === "build-finished") {
        finished = message.success === true;
        if (!finished) return false;
        continue;
      }
      if (message.reason !== "compiler-artifact") continue;
      // A malformed artifact message throws, and the check is unproved.
      const artifact = cargoArtifact.parse(raw);
      if (!artifact.target.kind.includes("proc-macro")) continue;
      const packageId = artifact.package_id;
      const candidate = candidates.get(packageId);
      if (!candidate) continue;
      const test = artifact.profile.test;
      const path = artifact.filenames[0];
      const seen = completed.get(packageId) ?? new Set<boolean>();
      if (
        !sameMacroTarget(artifact.target, candidate) ||
        featureKey(artifact.features) !== features.get(packageId) ||
        typeof test !== "boolean" ||
        (test && !candidate.test) ||
        seen.has(test) ||
        artifact.filenames.length !== 1 ||
        typeof path !== "string" ||
        dirname(path) !== join(targetDir, "debug", "deps") ||
        !path.endsWith(".rmeta") ||
        !confinedFile(path) ||
        files.has(path)
      )
        return false;
      files.add(path);
      seen.add(test);
      completed.set(packageId, seen);
    }
    return (
      finished &&
      [...candidates].every(
        ([packageId, target]) =>
          completed.get(packageId)?.size === (target.test ? 2 : 1) &&
          confinedFile(target.src_path) &&
          readFileSync(target.src_path, "utf8") ===
            capturedSources.get(target.src_path),
      )
    );
  } catch {
    options.signal?.throwIfAborted();
    return false;
  }
}

/**
 * C-43 review: the files where a proc macro failed to expand (it panicked,
 * was not built or could not be loaded), from `rust-analyzer diagnostics`.
 * The SCIP index does not carry diagnostics, and rust-analyzer exits 0 and
 * logs nothing when a proc macro panics. A link in such a file may name the
 * wrong item, so its answers are withheld.
 */
/**
 * Code rust-analyzer reports as inactive (`inactive-code`: disabled by cfg
 * in the run's configuration), per file relative to `project`, as
 * [startLine, startCol, endLine, endCol] (0-based, UTF-8 columns, as SCIP
 * ranges are). rust-analyzer does not analyse that code, so an occurrence
 * it reports there is no answer for this configuration.
 */
export function inactiveRanges(
  output: string,
  project: string,
): InactiveRanges {
  const ranges: InactiveRanges = {};
  const line =
    /file (.+?): \w+ Ra\("inactive-code", \w+\) from LineCol \{ line: (\d+), col: (\d+) \} to LineCol \{ line: (\d+), col: (\d+) \}: (.*)$/;
  for (const text of output.split(/\r?\n|\r/)) {
    const match = line.exec(text);
    if (!match) continue;
    const [, path, l0, c0, l1, c1, why] = match;
    // The diagnostics command does not set cfg(test), which the index sets
    // (ANALYZER_CONFIG): code inactive only because `test` is off is
    // indexed and active in the route's configuration.
    if (!/is (enabled|disabled)/.test(why!.replaceAll("test is disabled", "")))
      continue;
    const numbers = [l0, c0, l1, c1];
    const rel = path!.startsWith(project + sep)
      ? path!.slice(project.length + 1)
      : path!;
    (ranges[rel] ??= []).push(
      numbers.map(Number) as [number, number, number, number],
    );
  }
  return ranges;
}

export function procMacroFailures(
  output: string,
  project: string,
): { files: Map<string, string>; complete: boolean } {
  const files = new Map<string, string>();
  const line =
    /file (.+?): Error Ra\("macro-error", Error\) from LineCol \{ line: (\d+)[^}]*\} to LineCol \{[^}]*\}: (.*)$/;
  const lines = output.trimEnd().split(/\r?\n|\r/);
  for (const text of lines) {
    const match = line.exec(text);
    if (!match) continue;
    const [, path, row, message] = match;
    if (!/proc[- ]macro/i.test(message!)) continue;
    const rel = path!.startsWith(project + sep)
      ? path!.slice(project.length + 1)
      : path!;
    if (!files.has(rel))
      files.set(rel, `${toolMessage(message!)} (line ${Number(row) + 1})`);
  }
  return { files, complete: lines.at(-1) === "diagnostic scan complete" };
}
