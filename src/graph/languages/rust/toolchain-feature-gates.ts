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

/** The project setting that turns the all-features pass on. */
export const ALL_FEATURES_SETTING = "graph.rustAllFeatures";

const featureCondition = (conditions: unknown) =>
  Array.isArray(conditions)
    ? (conditions.find(
        (c): c is string => typeof c === "string" && /\bfeature\b/.test(c),
      ) ?? null)
    : null;

/** Folders a feature-gated `mod` declaration may load, with its condition. */
function gatedModuleFolders(rust: readonly GraphFile[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const file of rust)
    for (const symbol of file.result.symbols) {
      const data = (symbol.data ?? {}) as Record<string, unknown>;
      if (symbol.kind !== "module" || data.inline || data.unit) continue;
      const condition = featureCondition(data.conditions);
      if (!condition) continue;
      const dir = posix.dirname(file.path);
      const stem = posix.basename(file.path, ".rs");
      // A crate root or mod.rs declares children beside it; any other
      // module file declares them in its own folder.
      const base = ["lib", "main", "mod"].includes(stem)
        ? dir
        : posix.join(dir, stem);
      out.set(posix.join(base, symbol.name), condition);
      if (typeof data.path === "string" && data.path)
        out.set(posix.join(dir, data.path).replace(/\.rs$/, ""), condition);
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

/** Target roots a manifest gates behind `required-features`. */
function requiredFeatureRoots(
  manifests: readonly { path: string; text?: string | undefined }[],
): Set<string> {
  const out = new Set<string>();
  for (const manifest of manifests) {
    if (!manifest.text || posix.basename(manifest.path) !== "Cargo.toml")
      continue;
    const dir = posix.dirname(manifest.path);
    for (const block of manifest.text.split(/^\s*\[\[/m).slice(1)) {
      const kind = /^(bin|example|test|bench)\]\]/.exec(block)?.[1];
      if (!kind || !/^\s*required-features\s*=/m.test(block)) continue;
      const path = /^\s*path\s*=\s*"([^"]+)"/m.exec(block)?.[1];
      const name = /^\s*name\s*=\s*"([^"]+)"/m.exec(block)?.[1];
      const folder = TARGET_FOLDERS[kind as keyof typeof TARGET_FOLDERS];
      if (path) out.add(posix.normalize(posix.join(dir, path)));
      else if (name) {
        out.add(posix.join(dir, folder, `${name}.rs`));
        out.add(posix.join(dir, folder, name, "main.rs"));
      }
    }
  }
  return out;
}

/** Each of `skipped` that some feature may compile, with its gate. */
export function featureGates(
  skipped: readonly GraphFile[],
  rust: readonly GraphFile[],
  contexts: readonly { path: string; text?: string | undefined }[],
): Map<string, string> {
  const out = new Map<string, string>();
  if (!skipped.length) return out;
  const folders = gatedModuleFolders(rust);
  const roots = requiredFeatureRoots(contexts);
  for (const file of skipped) {
    if (roots.has(file.path)) {
      out.set(file.path, "required-features");
      continue;
    }
    const module = file.path.replace(/(\/mod)?\.rs$/, "");
    for (const [folder, condition] of folders)
      if (module === folder || module.startsWith(`${folder}/`)) {
        out.set(file.path, condition);
        break;
      }
  }
  return out;
}
