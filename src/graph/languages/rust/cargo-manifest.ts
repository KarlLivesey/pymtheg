// SPDX-License-Identifier: MIT
// Reading Cargo manifests: typed values with Cargo's defaults, workspace
// member globs and membership, and the dependency tables a manifest lists.
import { posix as p } from "node:path";
import { table, type TomlTable, type TomlValue } from "./toml.js";
import type { Dependency, Edition } from "./cargo.js";

/** A captured Cargo.toml: its path, directory and value (null when unreadable). */
export type ManifestDoc = {
  path: string;
  dir: string;
  value: TomlTable | null;
};

export function replacementPackage(id: string): string | undefined {
  const named = /^([\w-]+)[:@]\d+\./.exec(id);
  if (named) return named[1];
  if (!id.includes("://")) return;
  try {
    const source = new URL(id);
    const fragment = source.hash.slice(1);
    const name =
      /^([\w-]+)[:@]\d+\./.exec(fragment)?.[1] ??
      (/^\d+\./.test(fragment)
        ? p.basename(source.pathname).replace(/\.git$/, "")
        : undefined);
    return name && /^[\w-]+$/.test(name) ? name : undefined;
  } catch {
    return undefined;
  }
}
export const string = (v: TomlValue | undefined): string | undefined =>
  typeof v === "string" ? v : undefined;
export const strings = (v: TomlValue | undefined): string[] | null =>
  Array.isArray(v) && v.every((x) => typeof x === "string") ? v : null;
export const edition = (v: TomlValue | undefined): Edition | null =>
  v === undefined
    ? "2015"
    : typeof v === "string" && ["2015", "2018", "2021", "2024"].includes(v)
      ? (v as Edition)
      : null;
export const exactVersion = (
  requirement: string | undefined,
): string | undefined =>
  /^=\s*((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)$/.exec(
    requirement?.trim() ?? "",
  )?.[1];
// Only absent keys get Cargo defaults. A present value of an unexpected type
// has no default and cannot establish a root, name, activation or edition.
export const defaultString = (
  t: TomlTable | undefined,
  k: string,
  fallback: string,
): string | undefined => (t?.[k] === undefined ? fallback : string(t[k]));
export function glob(pattern: string, path: string): boolean | null {
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (c === "\\" || c === "^") return null;
    if (c === "*") {
      if (pattern[i + 1] === "*") {
        if (
          (i > 0 && pattern[i - 1] !== "/") ||
          (pattern[i + 2] !== undefined && pattern[i + 2] !== "/")
        )
          return null;
        i++;
        if (pattern[i + 1] === "/") {
          i++;
          re += "(?:.*/)?";
        } else re += ".*";
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else if (c === "[") {
      const end = pattern.indexOf("]", i + 1);
      if (end < 0) return null;
      let body = pattern.slice(i + 1, end);
      if (!body || body.includes("/")) return null;
      if (body.startsWith("!")) body = "^" + body.slice(1);
      re += "[" + body + "]";
      i = end;
    } else re += c.replace(/[.+^${}()|\]\\]/g, "\\$&");
  }
  try {
    return new RegExp("^" + re + "$").test(path);
  } catch {
    return null;
  }
}

export function dependencyTables(root: TomlTable | null): {
  values: TomlTable;
  kind: Dependency["kind"];
  condition?: string | undefined;
}[] {
  const result: {
    values: TomlTable;
    kind: Dependency["kind"];
    condition?: string | undefined;
  }[] = [];
  function add(owner: TomlTable, condition?: string) {
    for (const [key, kind] of [
      ["dependencies", "normal"],
      ["dev-dependencies", "dev"],
      ["build-dependencies", "build"],
    ] as const) {
      const values = table(owner[key]);
      if (values) result.push({ values, kind, condition });
    }
  }
  if (root) {
    add(root);
    for (const [target, v] of Object.entries(table(root.target) ?? {})) {
      const owner = table(v);
      if (!owner) continue;
      const condition =
        target.startsWith("cfg(") && target.endsWith(")")
          ? target
              .slice(4, -1)
              .replace(/\s+(?=(?:[^"\n]*"[^"\n]*")*[^"\n]*$)/g, "")
          : "?target:" + target;
      add(owner, condition);
    }
  }
  return result;
}

/** The workspace that owns a manifest, and whether its membership is known. */
export function workspaceFor(
  doc: ManifestDoc,
  docs: readonly ManifestDoc[],
  byPath: ReadonlyMap<string, ManifestDoc>,
): {
  doc?: typeof doc | undefined;
  known: boolean;
} {
  const pkg = table(doc.value?.package);
  if (pkg?.workspace !== undefined) {
    const path = string(pkg.workspace),
      target =
        path === undefined
          ? undefined
          : byPath.get(p.join(doc.dir, path, "Cargo.toml"));
    return {
      doc: target,
      known: !!target?.value && !!table(target.value.workspace),
    };
  }
  for (const candidate of docs
    .filter(
      (d) =>
        d.dir === doc.dir ||
        (!p.relative(d.dir, doc.dir).startsWith("..") &&
          !p.isAbsolute(p.relative(d.dir, doc.dir))),
    )
    .sort((a, b) => b.dir.length - a.dir.length)) {
    if (!candidate.value) return { doc: candidate, known: false };
    const ws = table(candidate.value.workspace);
    if (!ws) continue;
    if (candidate.dir === doc.dir) return { doc: candidate, known: true };
    const relative = p.relative(candidate.dir, doc.dir),
      members = ws.members === undefined ? [] : strings(ws.members),
      exclude = ws.exclude === undefined ? [] : strings(ws.exclude);
    if (!members || !exclude) return { doc: candidate, known: false };
    const excluded = exclude.map((g) => glob(g, relative));
    if (excluded.some((x) => x === null))
      return { doc: candidate, known: false };
    if (excluded.includes(true)) continue;
    const included = members.map((g) => glob(g, relative));
    if (included.some((x) => x === null))
      return { doc: candidate, known: false };
    if (included.includes(true)) return { doc: candidate, known: true };
    // Cargo also includes captured path dependencies of members. Build a
    // membership closure over literal paths; no directory or Cargo probing.
    const pending = docs.filter(
      (d) =>
        d.dir === candidate.dir ||
        members.some((g) => glob(g, p.relative(candidate.dir, d.dir)) === true),
    );
    const visited = new Set<string>();
    while (pending.length) {
      const member = pending.pop()!;
      if (visited.has(member.path)) continue;
      visited.add(member.path);
      if (member.path === doc.path) return { doc: candidate, known: true };
      for (const deps of dependencyTables(member.value))
        for (const v of Object.values(deps.values)) {
          const inherited = table(v)?.workspace === true;
          const source = inherited
            ? table(table(candidate.value.workspace)?.dependencies)?.[
                Object.entries(deps.values).find(([, x]) => x === v)?.[0] ?? ""
              ]
            : v;
          const path = string(table(source)?.path);
          if (!path) continue;
          const target = byPath.get(
            p.join(inherited ? candidate.dir : member.dir, path, "Cargo.toml"),
          );
          if (
            target &&
            !p.relative(candidate.dir, target.dir).startsWith("..") &&
            !exclude.some(
              (g) => glob(g, p.relative(candidate.dir, target.dir)) === true,
            )
          )
            pending.push(target);
        }
    }
  }
  return { known: true };
}
