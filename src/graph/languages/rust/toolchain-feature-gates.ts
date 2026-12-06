// SPDX-License-Identifier: MIT
/**
 * Whether a Rust file the default pass did not index may be compiled with
 * some Cargo feature on: its module is declared under a cfg that names a
 * feature (`#[cfg(feature = "x")] mod m;`, or an ancestor module is), or it
 * is the root of a Cargo target with `required-features`. The all-features
 * pass costs a second rust-analyzer run, so it runs only when this finds
 * such a file. It only decides whether to try: the pass still answers just
 * what rust-analyzer indexes, so a file this misses stays source-only.
 */
import { posix } from "node:path";
import type { GraphFile } from "../../types.js";

const featureCondition = (conditions: unknown) =>
  Array.isArray(conditions) &&
  conditions.some((c) => typeof c === "string" && /\bfeature\b/.test(c));

/** Folders whose files a feature-gated `mod` declaration may load. */
function gatedModuleFolders(rust: readonly GraphFile[]): Set<string> {
  const out = new Set<string>();
  for (const file of rust)
    for (const symbol of file.result.symbols) {
      const data = (symbol.data ?? {}) as Record<string, unknown>;
      if (symbol.kind !== "module" || data.inline || data.unit) continue;
      if (!featureCondition(data.conditions)) continue;
      const dir = posix.dirname(file.path);
      const stem = posix.basename(file.path, ".rs");
      // A crate root or mod.rs declares children beside it; any other
      // module file declares them in its own folder.
      const base = ["lib", "main", "mod"].includes(stem)
        ? dir
        : posix.join(dir, stem);
      out.add(posix.join(base, symbol.name));
      if (typeof data.path === "string" && data.path)
        out.add(posix.join(dir, data.path).replace(/\.rs$/, ""));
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

/** Whether any of `skipped` may be compiled with some feature on. */
export function featureGated(
  skipped: readonly GraphFile[],
  rust: readonly GraphFile[],
  contexts: readonly { path: string; text?: string | undefined }[],
): boolean {
  if (!skipped.length) return false;
  const folders = gatedModuleFolders(rust);
  const roots = requiredFeatureRoots(contexts);
  return skipped.some((file) => {
    if (roots.has(file.path)) return true;
    const module = file.path.replace(/(\/mod)?\.rs$/, "");
    for (const folder of folders)
      if (module === folder || module.startsWith(`${folder}/`)) return true;
    return false;
  });
}
