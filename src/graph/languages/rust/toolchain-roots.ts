// SPDX-License-Identifier: MIT
/**
 * The Rust toolchain route for a checkout with no root Cargo.toml: one run
 * per root manifest (a workspace, or a package in no workspace), because
 * `rust-analyzer scip` indexes one project at a time. Each run's index
 * documents its own crates; the documents of every run are joined to the
 * snapshot together, so a call into another root's crate finds that crate's
 * definitions in its own run. A root that cannot run, or runs partially,
 * withholds the answers of its own files only.
 */
import type { FurtherInputs } from "./toolchain-cache.js";
import type { UnfinishedScript } from "./toolchain-script-gaps.js";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join, posix } from "node:path";
import type { GraphFile, Json, ToolchainRequest } from "../../types.js";
import { fileFacts } from "../../identity.js";
import type { Expansions, KeptNames } from "./toolchain-expansions.js";
import type { LibraryImpls } from "./library-impls.js";
import { joinScip } from "./toolchain-join.js";
import { macroItems, withMacroItems } from "./toolchain-macro-items.js";
import type { PackageBuilds } from "./toolchain-project-file.js";
import type { ScipDocument } from "./scip.js";
import type { CargoFacts } from "./toolchain-cargo.js";
import { readToml, table } from "./toml.js";

/** What one root's run gives the join (toolchain-route.ts `route`, sub mode). */
export interface RootPart {
  documents: ScipDocument[];
  withheld: Record<string, string>;
  partial: string[];
  facts: CargoFacts;
  scripts: UnfinishedScript[];
  expansions: Expansions;
  builds?: PackageBuilds[];
  /** What the run read (toolchain-cache.ts). */
  further?: FurtherInputs;
  /** The key the freshness check computes for this root (resolved, or the base key when not cached). */
  key: string;
  cached: boolean;
  configuration: string;
  probe: Json;
  rustAnalyzer: string;
  analyzerVersion: string;
  rustc: string;
  elapsedMs: number;
  /** Observations only: each step of a fresh run. */
  stages?: Record<string, number>;
}

const manifestDir = (path: string) => posix.dirname(path).replace(/^\.$/, "");

/**
 * Root manifests among the captured Cargo files: every Cargo.toml that
 * declares a workspace, and every package manifest under no workspace
 * manifest's folder. Folders relative to the checkout, sorted.
 */
export function rootManifests(
  contexts: readonly { path: string; text?: string | undefined }[],
): string[] {
  const manifests = contexts.filter(
    (file) =>
      posix.basename(file.path) === "Cargo.toml" && file.text !== undefined,
  );
  const workspaces = manifests
    .filter((file) => /^\s*\[workspace\]/m.test(file.text!))
    .map((file) => manifestDir(file.path));
  const inside = (dir: string, outer: string) =>
    dir !== outer && (outer === "" || dir.startsWith(outer + "/"));
  return manifests
    .filter(
      (file) =>
        /^\s*\[(workspace|package)\]/m.test(file.text!) &&
        !workspaces.some((outer) => inside(manifestDir(file.path), outer)),
    )
    .map((file) => manifestDir(file.path))
    .sort();
}

/** One run of the route: a root alone, or a group of roots in one workspace. */
export type RootRun =
  | { dir: string; covers: string[] }
  | { dir: ""; covers: string[]; manifest: string };

/** Where a group's synthetic workspace lives in the run's copy (never the checkout). */
export const GROUP = "";

/**
 * The runs for these roots. Packages that bring nothing of their own to a
 * build (no workspace, no Cargo.lock beside them, no Cargo configuration
 * under their folder) and have distinct names share one run: a workspace
 * of them written into the run's copy, so rust-analyzer analyses their
 * shared dependencies once. Every other root runs alone. The group's
 * answers are for that workspace's configuration (its unified features),
 * which the route records.
 */
export function rootRuns(
  contexts: readonly { path: string; text?: string | undefined }[],
  roots: readonly string[],
): RootRun[] {
  const text = (path: string) =>
    contexts.find((file) => file.path === path)?.text;
  const names = new Map<string, number>();
  const candidates = roots.filter((dir) => {
    if (dir === "") return false;
    const manifest = text(`${dir}/Cargo.toml`) ?? "";
    if (!/^\s*\[package\]/m.test(manifest)) return false;
    if (/^\s*\[workspace\]/m.test(manifest)) return false;
    if (text(`${dir}/Cargo.lock`) !== undefined) return false;
    if (
      contexts.some(
        (file) =>
          file.path.startsWith(dir + "/") &&
          /(^|\/)\.cargo\/config(\.toml)?$/.test(file.path),
      )
    )
      return false;
    const name = table(readToml(manifest)?.package)?.name;
    if (typeof name !== "string") return false;
    names.set(name, (names.get(name) ?? 0) + 1);
    return true;
  });
  const nameOf = (dir: string) =>
    table(readToml(text(`${dir}/Cargo.toml`) ?? "")?.package)?.name as string;
  const grouped = candidates.filter((dir) => names.get(nameOf(dir)) === 1);
  const runs: RootRun[] = roots
    .filter((dir) => grouped.length < 2 || !grouped.includes(dir))
    .map((dir) => ({ dir, covers: [dir] }));
  if (grouped.length >= 2)
    runs.unshift({
      dir: GROUP,
      covers: grouped,
      manifest: `[workspace]\nresolver = "2"\nmembers = [${grouped.map((dir) => JSON.stringify(dir)).join(", ")}]\n`,
    });
  return runs;
}

/** Items under a root's folder, with paths relative to it. */
export function underRoot<T extends { path: string }>(
  items: readonly T[],
  dir: string,
): T[] {
  return items
    .filter((item) => item.path.startsWith(dir + "/"))
    .map((item) => ({ ...item, path: item.path.slice(dir.length + 1) }));
}

/** A root's own cache folder: each keeps its newest indexes (toolchain-cache.ts). */
export const rootWorkDir = (workDir: string, dir: string) =>
  join(
    workDir,
    "rust-roots",
    createHash("sha256").update(dir).digest("hex").slice(0, 16),
  );

/** The route's key over every root, as the run and the freshness check compute it. */
export function combinedKey(entries: readonly [string, string][]): string {
  return createHash("sha256").update(JSON.stringify(entries)).digest("hex");
}

/** The root a checkout path belongs to (the deepest), if any. */
const rootOf = (roots: readonly string[], path: string) =>
  roots
    .filter((dir) => path.startsWith(dir + "/"))
    .sort((a, b) => b.length - a.length)[0];

export interface RootlessOutcome {
  builds: PackageBuilds[];
  answers: ReturnType<typeof joinScip>;
  items: ReturnType<typeof macroItems>;
  note: Json;
}

/**
 * Joins every root's documents to the snapshot. `failed` holds each root
 * that gave no part, with the key or reason its run recorded.
 */
/** A root whose run gave no index. `again`: it was ended from outside, so
 * the same files can give one. */
export interface RootFailure {
  dir: string;
  reason: string;
  key?: string;
  again?: boolean;
  /** rust-analyzer crashed (toolchain-crash.ts). */
  crashed?: boolean;
}
/** Whether a run was ended from outside: by a signal, for its time, or before
 * the machine ran out of memory (toolchain-memory.ts). */
export const endedFromOutside = (reason: string): boolean =>
  /\bended by SIG|\btimed_out\b|\bbefore this machine ran out of memory\b/.test(
    reason,
  );

export function joinRoots(
  projectId: string,
  roots: readonly string[],
  parts: readonly (RootPart & { dir: string; covers: string[] })[],
  failed: readonly RootFailure[],
  rust: readonly GraphFile[],
  libraryImpls: LibraryImpls,
  /** For a folder below the checkout's root. */
  beside?: Parameters<typeof joinScip>[2]["beside"],
): RootlessOutcome {
  const withheld: Record<string, string> = {};
  const usable = new Set(
    parts.filter((part) => !part.partial.length).flatMap((part) => part.covers),
  );
  const why = new Map<string, string>([
    ...failed.map((root) => [root.dir, root.reason] as [string, string]),
    ...parts
      .filter((part) => part.partial.length)
      .flatMap((part) =>
        part.covers.map((dir) => [dir, part.partial[0]!] as [string, string]),
      ),
  ]);
  for (const part of parts)
    for (const [path, reason] of Object.entries(part.withheld))
      withheld[posix.join(part.dir, path)] = reason;
  // A group's run indexes the whole copy: only its members' files answer.
  for (const file of rust) {
    const dir = rootOf(roots, file.path);
    if (dir === undefined) withheld[file.path] = "in no root manifest";
    else if (!usable.has(dir))
      withheld[file.path] = `root ${dir}: ${why.get(dir) ?? "no index"}`;
  }
  // Each document once, under its checkout path; documents outside the
  // checkout (a path dependency beside it) are left out.
  const documents = new Map<string, ScipDocument>();
  // What macros kept is known for the run whose document answers.
  const expansions: Record<string, readonly KeptNames[]> = {};
  const unmarked = new Set<string>();
  for (const part of parts)
    for (const doc of part.documents) {
      const path = posix.normalize(posix.join(part.dir, doc.path));
      if (path.startsWith("..") || documents.has(path)) continue;
      documents.set(path, { ...doc, path });
      // Only a run from our own project file knows its builds.
      if (!part.builds) unmarked.add(path);
      const kept = part.expansions.files[doc.path];
      if (kept) expansions[path] = kept;
    }
  const union = (pick: (facts: CargoFacts) => readonly string[]) => [
    ...new Set(parts.flatMap((part) => pick(part.facts))),
  ];
  const facts: CargoFacts = {
    procMacroPackages: union((f) => f.procMacroPackages).sort(),
    procMacroTargets: union((f) => f.procMacroTargets).sort(),
    libraryRoots: parts
      .flatMap((part) =>
        part.facts.libraryRoots.map((path) => posix.join(part.dir, path)),
      )
      .sort(),
    ambiguousCrates: union((f) => f.ambiguousCrates ?? []).sort(),
  };
  const answering = rust.filter(
    (file) => file.result.status !== "failed" && !(file.path in withheld),
  );
  const items = macroItems([...documents.values()], answering);
  const answers = joinScip(
    [...documents.values()],
    answering
      .map((file) => withMacroItems(file, items))
      .map((file) => ({
        path: file.path,
        text: file.text,
        result: file.result,
        symbolIds: fileFacts(projectId, file).symbols.map((s) => s.id),
      })),
    {
      ...facts,
      libraryImpls,
      ...(beside ? { beside } : {}),
      expansions,
      unmarked: {
        files: unmarked,
        outside: new Set(union((f) => f.outsideCrates ?? [])),
      },
    },
  );
  const keys: [string, string][] = roots.map((dir) => {
    const part = parts.find((p) => p.covers.includes(dir));
    const failure = failed.find((f) => f.dir === dir);
    return [
      dir,
      part?.key ?? failure?.key ?? `unavailable:${failure?.reason ?? ""}`,
    ];
  });
  const first = parts[0]!;
  const scripts = parts.flatMap((part) => part.scripts).slice(0, 20);
  return {
    answers,
    items,
    builds: parts.flatMap((part) =>
      (part.builds ?? []).map((pkg) => ({
        ...pkg,
        folder: posix.join(part.dir, pkg.folder).replace(/^\.$/, ""),
        dev: pkg.dev.map((path) => posix.join(part.dir, path)),
      })),
    ),
    note: {
      status: "available",
      rustAnalyzer: first.rustAnalyzer,
      version: first.analyzerVersion,
      rustc: first.rustc,
      probe: first.probe,
      configuration: `${first.configuration}, one run per root manifest (${usable.size} of ${roots.length} roots answer)`,
      cached: parts.every((part) => part.cached),
      key: combinedKey(keys),
      analyzerMs: Math.round(
        parts.reduce((sum, part) => sum + part.elapsedMs, 0),
      ),
      documents: answers.documents,
      partial: [],
      ...(scripts.length
        ? { unfinishedScripts: scripts as unknown as Json }
        : {}),
      roots: roots
        .filter((dir) => !usable.has(dir))
        .map((dir) => ({
          root: dir,
          reason: why.get(dir) ?? "no index",
          ...(failed.some((each) => each.dir === dir && each.again)
            ? { again: true }
            : {}),
        }))
        .sort((a, b) => Number("again" in b) - Number("again" in a))
        .slice(0, 20),
      withheld: Object.keys(withheld).length,
      join: answers.counts as unknown as Json,
    },
  };
}

/** The request each root runs under: its folder as the root, its own cache. */
export function rootRequest(
  request: ToolchainRequest,
  dir: string,
  note: (note: Json) => void,
): ToolchainRequest {
  const { rustManifest: _manifest, rustInputs: _inputs, ...rest } = request;
  void _manifest;
  void _inputs;
  return {
    ...rest,
    root: join(request.root, dir),
    checkout: request.checkout ?? request.root,
    workDir: rootWorkDir(request.workDir, dir),
    note,
  };
}

/**
 * A build target named by the root's own Cargo configuration whose standard
 * library this toolchain lacks: the run could only end partial, so the
 * route says so before copying or running anything. Cargo's own answer
 * (`cargo config get`) still decides every run that starts.
 */
export function uninstalledTarget(
  contexts: readonly { path: string; text?: string | undefined }[],
  install: { host: string; sysroot: string },
): string | undefined {
  for (const path of [".cargo/config.toml", ".cargo/config"]) {
    const text = contexts.find((file) => file.path === path)?.text;
    if (text === undefined) continue;
    const target = table(readToml(text)?.build)?.target;
    if (
      typeof target === "string" &&
      target !== install.host &&
      !target.endsWith(".json") &&
      !existsSync(join(install.sysroot, "lib", "rustlib", target, "lib"))
    )
      return `the build target ${target} is not installed for this toolchain (rustup target add ${target})`;
    return undefined;
  }
  return undefined;
}
