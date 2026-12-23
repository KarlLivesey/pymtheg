// SPDX-License-Identifier: MIT
/**
 * Which Rust files the default pass did not index may be compiled with
 * some Cargo feature on, and the condition that gates each: its module is
 * declared under a cfg that names a feature (`#[cfg(feature = "x")] mod m;`,
 * or an ancestor module is), or it is the root of a Cargo target with
 * `required-features`. The all-features pass (opt-in, `graph.rustAllFeatures`)
 * runs only when this finds such a file; with the pass off, those files'
 * links say which feature and setting would answer them. It only decides
 * whether to try: the pass still answers just what rust-analyzer indexes.
 */
import { posix } from "node:path";
import type { GraphFile } from "../../types.js";
import { moduleFiles } from "./toolchain-inactive.js";

/** The project setting that turns the all-features pass on. */
export const ALL_FEATURES_SETTING = "graph.rustAllFeatures";

const featureCondition = (conditions: unknown) =>
  Array.isArray(conditions)
    ? (conditions.find(
        (c): c is string => typeof c === "string" && /\bfeature\b/.test(c),
      ) ?? null)
    : null;

/** Folders a conditional `mod` declaration may load, with its conditions. */
function gatedModuleFolders(rust: readonly GraphFile[]) {
  const out = new Map<string, string[]>();
  for (const file of rust)
    for (const symbol of file.result.symbols) {
      const data = (symbol.data ?? {}) as Record<string, unknown>;
      if (symbol.kind !== "module" || data.inline || data.unit) continue;
      const conditions = ((data.conditions ?? []) as unknown[]).map(String);
      if (!conditions.length) continue;
      const dir = posix.dirname(file.path);
      const stem = posix.basename(file.path, ".rs");
      // A crate root or mod.rs declares children beside it; any other
      // module file declares them in its own folder.
      const base = ["lib", "main", "mod"].includes(stem)
        ? dir
        : posix.join(dir, stem);
      out.set(posix.join(base, symbol.name), conditions);
      if (typeof data.path === "string" && data.path)
        out.set(posix.join(dir, data.path).replace(/\.rs$/, ""), conditions);
    }
  return out;
}

/** Where Cargo looks for a target of each kind by default. */
const TARGET_FOLDERS = {
  bin: "src/bin",
  example: "examples",
  test: "tests",
  bench: "benches",
};

/** Target roots a manifest gates behind `required-features`, with those. */
function requiredFeatureRoots(
  manifests: readonly { path: string; text?: string | undefined }[],
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const manifest of manifests) {
    if (!manifest.text || posix.basename(manifest.path) !== "Cargo.toml")
      continue;
    const dir = posix.dirname(manifest.path);
    for (const block of manifest.text.split(/^\s*\[\[/m).slice(1)) {
      const kind = /^(bin|example|test|bench)\]\]/.exec(block)?.[1];
      const required = /^\s*required-features\s*=\s*\[([^\]]*)\]/m.exec(block);
      if (!kind || !required) continue;
      const features = [...required[1]!.matchAll(/"([^"]+)"/g)].map(
        ([, name]) => `feature=${JSON.stringify(name)}`,
      );
      const path = /^\s*path\s*=\s*"([^"]+)"/m.exec(block)?.[1];
      const name = /^\s*name\s*=\s*"([^"]+)"/m.exec(block)?.[1];
      const folder = TARGET_FOLDERS[kind as keyof typeof TARGET_FOLDERS];
      if (path) out.set(posix.normalize(posix.join(dir, path)), features);
      else if (name) {
        out.set(posix.join(dir, folder, `${name}.rs`), features);
        out.set(posix.join(dir, folder, name, "main.rs"), features);
      }
    }
  }
  return out;
}

/**
 * The conditions each of these files is compiled under: those of the `mod`
 * declarations above it and the features its Cargo target requires.
 */
export function fileConditions(
  files: readonly GraphFile[],
  rust: readonly GraphFile[],
  contexts: readonly { path: string; text?: string | undefined }[],
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (!files.length) return out;
  const folders = gatedModuleFolders(rust);
  const byPath = new Map(rust.map((file) => [file.path, file]));
  const targets = [...requiredFeatureRoots(contexts)].map(
    ([root, features]) => ({ features, reached: moduleFiles([root], byPath) }),
  );
  for (const { path } of files) {
    const module = path.replace(/(\/mod)?\.rs$/, "");
    const conditions = [
      ...targets.flatMap(({ features, reached }) =>
        reached.has(path) ? features : [],
      ),
      ...[...folders].flatMap(([folder, own]) =>
        module === folder || module.startsWith(`${folder}/`) ? own : [],
      ),
    ];
    if (conditions.length) out.set(path, [...new Set(conditions)]);
  }
  return out;
}

/** Those files that some feature may compile, with the condition naming it. */
export const featureGates = (
  conditions: ReadonlyMap<string, readonly string[]>,
): Map<string, string> =>
  new Map(
    [...conditions].flatMap(([path, own]) => {
      const gate = featureCondition(own);
      return gate === null ? [] : [[path, gate]];
    }),
  );
