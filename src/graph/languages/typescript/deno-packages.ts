// SPDX-License-Identifier: MIT
import { isBuiltin } from "node:module";
import { posix } from "node:path";
import { record } from "./deno-config.js";

/** Package exports Deno can route a bare specifier to: self-exports, linked and installed packages. */

export interface SelfExports {
  /** An unreadable package still ends the nearest-manifest search. */
  manifests: ReadonlyMap<string, Record<string, unknown> | undefined>;
  hasSource: (path: string) => boolean;
  /**
   * C-99 (provisional): the physical checkout directory Deno's manual
   * `node_modules` lookup proves for a package name from a directory, or
   * undefined when absent or unverified. Only installed analysis has one.
   */
  installedProvider?: (directory: string, name: string) => string | undefined;
  installedManifest?: (directory: string) => string | undefined;
}

export const packageName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const safeExportPath = (path: string, wildcard = false) =>
  path
    .split("/")
    .every(
      (part) =>
        (wildcard ? /^[\w.@+*-]+$/ : /^[\w.@+-]+$/).test(part) &&
        part !== "." &&
        part !== ".." &&
        part.toLowerCase() !== "node_modules",
    );

/** The exact export wins, then the longest pattern prefix and suffix. */
function exportTarget(exports: Record<string, unknown>, subpath: string) {
  const keys = Object.keys(exports);
  if (
    keys.some(
      (key) =>
        key !== "." &&
        (!key.startsWith("./") ||
          !safeExportPath(key.slice(2), true) ||
          key.indexOf("*") !== key.lastIndexOf("*")),
    )
  )
    return undefined;
  if (Object.hasOwn(exports, subpath)) return exports[subpath];
  let best: { key: string; prefix: number; capture: string } | undefined;
  for (const key of keys) {
    const prefix = key.indexOf("*");
    if (prefix < 0 || subpath.length < key.length) continue;
    const suffix = key.slice(prefix + 1);
    if (
      !subpath.startsWith(key.slice(0, prefix)) ||
      !subpath.endsWith(suffix) ||
      (best &&
        (prefix < best.prefix ||
          (prefix === best.prefix && key.length <= best.key.length)))
    )
      continue;
    best = {
      key,
      prefix,
      capture: subpath.slice(prefix, subpath.length - suffix.length),
    };
  }
  if (!best) return undefined;
  const value = exports[best.key];
  return typeof value === "string"
    ? value.replaceAll("*", () => best.capture)
    : undefined;
}

// The default import routes can consider these conditions. A branch before
// `import` under any of them needs a separate proof of type agreement.
const importConditions = new Set([
  "default",
  "deno",
  "node",
  "node-addons",
  "module",
  "module-sync",
  "import",
  "types",
  "browser",
]);

/** The explicitly paired runtime and type entries of a default ESM export. */
export function installedImportPaths(
  directory: string,
  specifier: string,
  text: string,
) {
  let manifest: Record<string, unknown> | undefined;
  try {
    manifest = record(JSON.parse(text.replace(/^\uFEFF/, "")));
  } catch {
    return undefined;
  }
  if (manifest?.name !== specifier) return undefined;
  const exports = record(manifest.exports);
  const entry = exports && record(exportTarget(exports, "."));
  if (
    !entry ||
    Object.keys(entry).find((key) => importConditions.has(key)) !== "import"
  )
    return undefined;
  const selected = record(entry.import);
  if (!selected || Object.keys(selected).join(",") !== "types,default")
    return undefined;
  const { types, default: runtime } = selected;
  if (
    typeof types !== "string" ||
    !types.startsWith("./") ||
    !safeExportPath(types.slice(2)) ||
    !/\.d\.(?:ts|mts|cts)$/.test(types) ||
    typeof runtime !== "string" ||
    !runtime.startsWith("./") ||
    !safeExportPath(runtime.slice(2)) ||
    !/\.(?:js|mjs|cjs)$/.test(runtime)
  )
    return undefined;
  return {
    types: posix.join(directory, types),
    runtime: posix.join(directory, runtime),
  };
}

/** A string source export of `manifest` (in `directory`) for `specifier`. */
function packageExportPath(
  directory: string,
  manifest: Record<string, unknown> | undefined,
  name: string,
  specifier: string,
  hasSource: (path: string) => boolean,
): string | undefined {
  const subpath = "." + specifier.slice(name.length);
  if (subpath !== "." && !safeExportPath(subpath.slice(2))) return undefined;
  const exports = record(manifest?.exports);
  if (!exports) return undefined;
  const target = exportTarget(exports, subpath);
  if (
    typeof target !== "string" ||
    !target.startsWith("./") ||
    !safeExportPath(target.slice(2)) ||
    !/\.(?:ts|tsx|mts)$/.test(target) ||
    /\.d\.(?:ts|mts)$/.test(target)
  )
    return undefined;
  const path = posix.join(directory, target);
  return hasSource(path) ? path : undefined;
}

/**
 * C-99 (provisional): a package that Deno's manual `node_modules` lookup
 * finds through a link to a captured checkout package. The installed
 * lookup must prove the directory, and its captured manifest must carry
 * the package's name and a string source export.
 */
export function linkedExportPath(
  specifier: string,
  from: string,
  { manifests, hasSource, installedProvider }: SelfExports,
  denoNames: ReadonlySet<string>,
): string | undefined {
  // Deno applies its config to checkout modules, never to an npm package's
  // own files; their imports keep their existing route (C-99 audit).
  if (
    !installedProvider ||
    isBuiltin(specifier) ||
    from.split("/").includes("node_modules")
  )
    return undefined;
  const parts = specifier.split("/");
  const name = specifier.startsWith("@")
    ? parts.slice(0, 2).join("/")
    : parts[0]!;
  if (!packageName.test(name) || denoNames.has(name)) return undefined;
  let directory = posix.dirname(from);
  while (!manifests.has(directory) && directory !== ".")
    directory = posix.dirname(directory);
  // The importing package's own name is the self-export route.
  if (manifests.get(directory)?.name === name) return undefined;
  const provider = installedProvider(posix.dirname(from), name);
  if (provider === undefined) return undefined;
  const manifest = manifests.get(provider);
  if (manifest?.name !== name) return undefined;
  return packageExportPath(provider, manifest, name, specifier, hasSource);
}

export function selfExportPath(
  specifier: string,
  from: string,
  { manifests, hasSource }: SelfExports,
  denoExportNames: ReadonlySet<string>,
): string | undefined {
  let directory = posix.dirname(from);
  while (!manifests.has(directory) && directory !== ".")
    directory = posix.dirname(directory);
  const manifest = manifests.get(directory);
  const name = manifest?.name;
  if (typeof name !== "string" || !packageName.test(name)) return undefined;
  if (
    denoExportNames.has(name) ||
    isBuiltin(specifier) ||
    (specifier !== name && !specifier.startsWith(name + "/"))
  )
    return undefined;
  return packageExportPath(directory, manifest, name, specifier, hasSource);
}
