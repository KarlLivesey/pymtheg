// SPDX-License-Identifier: MIT
// What the local registry cache holds, for the dependency check
// (dependency-check.ts): the cached versions of each package and what a
// manifest entry asks for. Versions for links come only from Cargo.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { string, strings } from "./cargo-manifest.js";
import { table, type TomlTable } from "./toml.js";

export type Listing = {
  /** Package name -> versions with a cached archive, highest first. */
  versions: Map<string, string[]>;
  /** Archive path by `name@version`. */
  archives: Map<string, { cache: string; index: string }>;
};

/** The registry cache's archives, read once per call. */
export function cacheListing(home: string): Listing {
  const versions = new Map<string, string[]>();
  const archives = new Map<string, { cache: string; index: string }>();
  let indexes: string[] = [];
  try {
    indexes = readdirSync(join(home, "registry", "cache")).sort();
  } catch {
    // No cache: nothing to derive from.
  }
  for (const index of indexes) {
    let files: string[];
    try {
      files = readdirSync(join(home, "registry", "cache", index));
    } catch {
      continue;
    }
    for (const file of files) {
      const m = /^(.+)-(\d+\.\d+\.\d+(?:[-+][^/]*)?)\.crate$/.exec(file);
      if (!m) continue;
      const key = `${m[1]}@${m[2]}`;
      if (archives.has(key)) continue;
      archives.set(key, {
        cache: join(home, "registry", "cache", index, file),
        index,
      });
      versions.set(m[1]!, [...(versions.get(m[1]!) ?? []), m[2]!]);
    }
  }
  for (const list of versions.values()) list.sort(compareVersions).reverse();
  return { versions, archives };
}

function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const [core, pre] = v.split("+")[0]!.split(/-(.*)/s);
    return { nums: core!.split(".").map(Number), pre: pre ?? "" };
  };
  const x = parse(a),
    y = parse(b);
  for (let i = 0; i < 3; i++)
    if (x.nums[i] !== y.nums[i]) return (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre < y.pre ? -1 : 1;
}

type Request = {
  name: string;
  requirement: string;
  features: string[];
  defaults: boolean;
};

/** One dependency table entry as a registry request, or undefined. */
export function request(
  alias: string,
  value: TomlTable | string,
  workspaceDeps: TomlTable | undefined,
): Request | undefined {
  let entry: TomlTable = typeof value === "string" ? { version: value } : value;
  if (entry.workspace === true) {
    const inherited = workspaceDeps?.[alias];
    const base =
      typeof inherited === "string"
        ? { version: inherited }
        : (table(inherited) ?? undefined);
    if (!base) return undefined;
    entry = {
      ...base,
      features: [
        ...(strings(base.features) ?? []),
        ...(strings(entry.features) ?? []),
      ],
    };
  }
  if (
    entry.path !== undefined ||
    entry.git !== undefined ||
    entry.registry !== undefined
  )
    return undefined;
  const requirement = string(entry.version);
  if (!requirement) return undefined;
  return {
    name: string(entry.package) ?? alias,
    requirement,
    features: strings(entry.features) ?? [],
    defaults:
      entry["default-features"] !== false && entry.default_features !== false,
  };
}
